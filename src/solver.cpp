#include "hu/solver.hpp"
#include "hu/jam_mix.hpp"

#include <algorithm>
#include <chrono>
#include <numeric>
#include <thread>
#ifdef __APPLE__
#include <dispatch/dispatch.h>
#endif

namespace hu {
namespace {
using Clock = std::chrono::steady_clock;
constexpr int max_hands = 1128; // C(48,2) on the turn
constexpr int max_actions = 5; // Up to one observed opponent size beyond the wide menu.
// Blocker subtraction can lose small compatible weights. Limit the
// amplification of that absolute error in the normalized BR to 10^6.
constexpr double minimum_mass = 1e-6;
using Values = std::array<double, max_hands>;

struct Hole {
    int index;
    Card a, b;
};

// The order is independent of reaches. Equal ranks are always processed
// together, so a tie (including a hand paired with itself) contributes zero.
struct Runout {
    std::vector<Hole> hands;
    std::vector<int> end_of_rank, blocked;

    Runout(const Board& board, const std::vector<Hole>& all) {
        std::vector<std::pair<int, int>> order;
        for (auto h : all) {
            if (h.a == board.back() || h.b == board.back()) {
                blocked.push_back(h.index);
                continue;
            }
            order.emplace_back(rank7({h.a, h.b}, board), h.index);
        }
        std::sort(order.begin(), order.end());
        int last = -1;
        for (auto [rank, index] : order) {
            if (rank != last && !hands.empty()) end_of_rank.push_back(int(hands.size()));
            hands.push_back(all[index]);
            last = rank;
        }
        end_of_rank.push_back(int(hands.size()));
    }

    void showdown(const Values& reach, int stake, Values& out) const {
        // Signed balance = (mass below rank) + (mass through rank) - total.
        // Remove both cards separately. The identical pair's double
        // subtraction cancels, since it is in the tied rank group.
        double mass = 0, removed[52]{};
        int start = 0;
        for (int end : end_of_rank) {
            for (int i = start; i < end; ++i) {
                auto [h, a, b] = hands[i];
                out[h] = mass - removed[a] - removed[b];
            }
            for (int i = start; i < end; ++i) {
                auto [h, a, b] = hands[i];
                mass += reach[h];
                removed[a] += reach[h];
                removed[b] += reach[h];
            }
            for (int i = start; i < end; ++i) {
                auto [h, a, b] = hands[i];
                out[h] += mass - removed[a] - removed[b];
            }
            start = end;
        }
        for (auto [h, a, b] : hands)
            out[h] = (out[h] - (mass - removed[a] - removed[b])) * stake;
    }
};

struct Node {
    enum Type { Decision, Fold, Showdown, Chance } type = Decision;
    int seat = -1;
    int stake = 0;
    std::size_t offset = 0;
    std::vector<Action> actions;
    std::vector<Node> children;
    std::vector<Values> locked; // Optional immutable policy, action-major, compact hand order.
};

// A single public path augments the wide tree. Each extra bet belongs to
// the opponent. The actor may not revise how often any of its hands took
// an earlier action, including a check before the opponent's first bet.
struct Extension {
    const State& current;
    const RiverPlan& prior;

    void lock(Node& n, const State& s) const {
        std::vector<int> key;
        for (const auto& e : s.history)
            if (e.street == 3) key.push_back(e.action.to); // Check has to == 0.
        const auto found = prior.tables.find(key);
        if (found == prior.tables.end() || found->second.size() != 1326)
            throw std::invalid_argument("missing committed river policy");
        n.locked.resize(n.actions.size());
        int i = 0;
        for (int id = 0; id < 1326; ++id) {
            const auto& d = found->second[id];
            if (blocked(hand_of(id), s.board)) {
                if (!d.empty()) throw std::invalid_argument("board conflict in locked policy");
                continue;
            }
            if (d.size() != n.actions.size()) throw std::invalid_argument("incomplete locked menu");
            double sum = 0;
            for (std::size_t k = 0; k < d.size(); ++k) {
                auto [a, p] = d[k];
                if (a != n.actions[k] || !std::isfinite(p) || p < 0 || p > 1)
                    throw std::invalid_argument("invalid locked action or probability");
                n.locked[k][i] = p;
                sum += p;
            }
            if (std::abs(sum - 1.) > 1e-12) throw std::invalid_argument("invalid locked mass");
            ++i;
        }
    }

    void apply(Node& n, const State& s, Action observed) const {
        const bool missing = std::find(n.actions.begin(), n.actions.end(), observed) == n.actions.end();
        if (s.actor == current.actor) {
            if (missing) throw std::invalid_argument("unplanned earlier hero action");
            lock(n, s);
        } else if (missing) {
            // Include earlier extra sizes too, so a second extension reaches
            // exactly the information sets of the first one.
            if (observed.kind != Kind::Raise || !s.legal(observed))
                throw std::invalid_argument("invalid extra bet");
            auto pos = std::lower_bound(n.actions.begin(), n.actions.end(), observed.to,
                                        [](Action a, int to) { return a.to < to; });
            n.actions.insert(pos, observed);
        } else if (s.history.size() + 1 == current.history.size()) {
            throw std::invalid_argument("opponent bet already in wide tree");
        }
    }
};

// Shares only the public shape across rivers. The regret and average buffers
// are separated by river, action, and private hand.
struct Tree {
    bool wide;
    Card example_river;
    std::size_t entries = 0;

    Node build(State state, int sizes_left, const Extension* path = nullptr) {
        Node n;
        if (state.folded < 0 && state.street == 3 && state.board.size() == 4) {
            n.type = Node::Chance;
            auto river = state.board;
            river.push_back(example_river);
            state.reveal(river);
            n.children.push_back(build(state, 2));
        } else if (state.terminal) {
            n.type = state.folded < 0 ? Node::Showdown : Node::Fold;
            n.seat = state.folded;
            n.stake = state.initial - std::max(state.stack[0], state.stack[1]);
        } else {
            n.seat = state.actor;
            if (state.call()) n.actions.push_back({Kind::Fold});
            n.actions.push_back({state.call() ? Kind::Call : Kind::Check});
            if (state.legal({Kind::Raise, state.max_to()})) {
                auto size = [&](double fraction) {
                    const auto to = state.bet[1 - state.actor] +
                        std::lround((state.pot() + state.call()) * fraction);
                    Action a{Kind::Raise, int(std::clamp<long>(to, state.min_to(), state.max_to()))};
                    if (n.actions.back() != a) n.actions.push_back(a);
                };
                if (sizes_left > 0) {
                    if (wide && !state.call()) size(1. / 3);
                    size(state.call() ? .6 : .75);
                }
                Action jam{Kind::Raise, state.max_to()};
                if (n.actions.back() != jam) n.actions.push_back(jam);
            }
            const Action* observed = nullptr;
            if (path && state.history.size() < path->current.history.size()) {
                observed = &path->current.history[state.history.size()].action;
                path->apply(n, state, *observed);
            }
            n.offset = entries;
            const int cards = state.street == 3 && example_river >= 0 ? 48 : 1;
            entries += cards * n.actions.size() * max_hands;
            for (auto action : n.actions) {
                State child = state;
                child.act(action);
                n.children.push_back(build(child, sizes_left - (action.kind == Kind::Raise),
                                           observed && action == *observed ? path : nullptr));
            }
        }
        return n;
    }
};

// Each worker has private scratch space and writes one disjoint slice per
// river. Reduce in deck order for repeatability, regardless of thread order.
template<class F>
void parallel_for(int count, F f) {
#ifdef __APPLE__
    dispatch_apply_f(count, dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), &f, [](void* arg, std::size_t i) {
        (*static_cast<F*>(arg))(int(i));
    });
#else
    std::vector<std::jthread> threads;
    for (int i = 1; i < count; ++i) threads.emplace_back(f, i);
    f(0);
#endif
}

struct Scratch {
    std::array<Values, max_actions> branch;
    Values reach;
};

struct Solver {
    int count = 0;
    Values weights[2]{};
    Values avg_scale[2]{};
    bool needs_scale[2]{};
    Values available[2]{}; // exact opponent mass for each hand, before betting
    std::vector<Hole> hands;
    std::vector<Runout> runouts;
    Node root;
    std::vector<float> regret, average;
    std::vector<Values> chance_values;
    std::vector<Scratch> scratch;
    int workers = 1;
    double positive_discount = 0;
    double avg_weight = 0;
    double mass = 0;

    Solver(const State& state, const Ranges& ranges, bool wide, const Extension* path) {
        state.validate();
        if (state.terminal || (state.street != 2 && state.street != 3))
            throw std::invalid_argument("expected a live turn or river decision");
        for (int id = 0; id < 1326; ++id) {
            const Hand h = hand_of(id);
            for (int p : {0, 1})
                if (ranges[p][id] < 0 || !std::isfinite(ranges[p][id]))
                    throw std::invalid_argument("invalid range weight");
            if (blocked(h, state.board)) continue;
            hands.push_back({count, h[0], h[1]});
            for (int p : {0, 1}) weights[p][count] = ranges[p][id];
            ++count;
        }
        for (auto& w : weights) {
            double sum = std::accumulate(w.begin(), w.end(), 0.);
            if (!(sum > 0) || !std::isfinite(sum)) throw std::invalid_argument("empty range");
            for (double& x : w) x /= sum;
        }
        // Rescale only tiny FP64 priors before accumulating in FP32. The
        // multiplier is constant across a hand's actions and iterations,
        // so it cancels when the strategy is normalized at each information set.
        for (int p : {0,1}) for (int i=0; i<count; ++i) {
            const double w=weights[p][i];
            avg_scale[p][i]=1.;
            if (w>0 && w<4096.*std::numeric_limits<float>::min()) {
                avg_scale[p][i]=std::ldexp(1.,std::min(1023,-std::ilogb(w)));
                needs_scale[p]=true;
            }
        }
        // Sum compatible pairs directly. This check must not use the same
        // subtractive blocker arithmetic as the fast terminal sweeps.
        for (auto i : hands) {
            for (auto j : hands) {
                if (i.a == j.a || i.a == j.b || i.b == j.a || i.b == j.b) continue;
                available[0][i.index] += weights[1][j.index];
                available[1][j.index] += weights[0][i.index];
            }
            mass += weights[0][i.index] * available[0][i.index];
        }
        if (!(mass > 0)) throw std::invalid_argument("no compatible private hands");
        if (!std::isfinite(mass) || mass < minimum_mass)
            throw std::invalid_argument("compatible range mass below 1e-6, unreliable numerical precision");

        Card example = -1;
        if (state.street == 2) {
            for (Card c = 0; c < 52; ++c) {
                if (std::find(state.board.begin(), state.board.end(), c) != state.board.end()) continue;
                auto board = state.board;
                board.push_back(c);
                runouts.emplace_back(board, hands);
                example = c;
            }
            workers = std::clamp<int>(std::thread::hardware_concurrency(), 1, 12);
            chance_values.resize(48);
        } else {
            runouts.emplace_back(state.board, hands);
        }
        // Per street: check, bet, raise, jam, response. Scratch for the
        // current street is distinct from that of each river worker.
        // A nested extension may add a third non-all-in bet on the river.
        scratch.resize(state.street == 2 ? 5 * (workers + 1) : (path ? 6 : 5));
        Tree tree{wide, example};
        root = tree.build(state, state.call() ? 1 : 2, path);
        if (tree.entries * sizeof(float) * 2 > 512ULL * 1024 * 1024)
            throw std::length_error("strategy buffers exceed solver memory limit");
        regret.resize(tree.entries);
        average.resize(tree.entries);
    }

    // Inclusion-exclusion restores the double-subtracted identical combo.
    void fold(const Node& n, int p, int r, const Values& reach, Values& out) const {
        const auto& legal = r < 0 ? hands : runouts[r].hands;
        double total = 0, removed[52]{};
        for (auto [i, a, b] : legal) {
            total += reach[i];
            removed[a] += reach[i];
            removed[b] += reach[i];
        }
        int gain = n.seat == p ? -n.stake : n.stake;
        for (auto [i, a, b] : legal)
            out[i] = gain * (total - removed[a] - removed[b] + reach[i]);
    }

    template<bool best_response>
    void walk(const Node& n, int p, int r, const Values& reach, Values& out, Scratch* tmp) {
        if (n.type == Node::Fold) return fold(n, p, r, reach, out);
        if (n.type == Node::Showdown) return runouts[r].showdown(reach, n.stake, out);
        if (n.type == Node::Chance) {
            parallel_for(workers, [&](int worker) {
                for (int card = worker; card < 48; card += workers)
                    walk<best_response>(n.children.front(), p, card, reach,
                                        chance_values[card], &scratch[5 * (worker + 1)]);
            });
            std::fill_n(out.data(), count, 0.);
            for (int card = 0; card < 48; ++card) {
                for (auto h : runouts[card].blocked) chance_values[card][h] = 0;
                for (int i = 0; i < count; ++i) out[i] += chance_values[card][i];
            }
            for (int i = 0; i < count; ++i) out[i] /= 44.;
            return;
        }

        if (!n.locked.empty()) {
            // In both regret updates and BR sweeps, the fixed player's
            // own CFV is a policy-weighted sum. The other player sees
            // exactly that same policy as a factor in opponent reach.
            std::fill_n(out.data(), count, 0.);
            auto& child = tmp->branch[0];
            for (std::size_t a = 0; a < n.actions.size(); ++a) {
                const auto& pi = n.locked[a];
                if (n.seat == p) {
                    walk<best_response>(n.children[a], p, r, reach, child, tmp + 1);
                    for (int i = 0; i < count; ++i) out[i] += pi[i] * child[i];
                } else {
                    for (int i = 0; i < count; ++i) tmp->reach[i] = pi[i] * reach[i];
                    walk<best_response>(n.children[a], p, r, tmp->reach, child, tmp + 1);
                    for (int i = 0; i < count; ++i) out[i] += child[i];
                }
            }
            return;
        }
        switch (n.actions.size()) {
            case 2: return decision<best_response, 2>(n, p, r, reach, out, tmp);
            case 3: return decision<best_response, 3>(n, p, r, reach, out, tmp);
            case 4: return decision<best_response, 4>(n, p, r, reach, out, tmp);
            case 5: return decision<best_response, 5>(n, p, r, reach, out, tmp);
            default: throw std::logic_error("unsupported solver action count");
        }
    }

    // Fix the action count in the inner loops to permit SIMD across hands.
    template<bool best_response, int size>
    void decision(const Node& n, int p, int r, const Values& reach, Values& out, Scratch* tmp) {
        const auto base = n.offset + std::max(0, r) * size * max_hands;
        float* reg = regret.data() + base;
        float* avg = average.data() + base;
        auto& values = tmp->branch;
        if (n.seat == p) {
            for (int a = 0; a < size; ++a)
                walk<best_response>(n.children[a], p, r, reach, values[a], tmp + 1);
            if constexpr (best_response) {
                // All hidden opponent histories have already been summed.
                std::copy_n(values[0].data(), count, out.data());
                for (int a = 1; a < size; ++a)
                    for (int i = 0; i < count; ++i) out[i] = std::max(out[i], values[a][i]);
            } else {
                for (int i = 0; i < count; ++i) {
                    double sum = 0, weighted = 0, unweighted = 0;
                    for (int a = 0; a < size; ++a) {
                        double w = std::max(0.f, reg[a * max_hands + i]);
                        sum += w;
                        weighted += w * values[a][i];
                        unweighted += values[a][i];
                    }
                    out[i] = sum > 0 ? weighted / sum : unweighted / size;
                    for (int a = 0; a < size; ++a) {
                        auto& x = reg[a * max_hands + i];
                        double next = x + (values[a][i] - out[i]);
                        x = float(next * (next > 0 ? positive_discount : .5));
                    }
                }
            }
        } else {
            // From p's perspective only opponent reach propagates. It is
            // precisely that opponent's own reach for strategy averaging.
            const float* source = best_response ? avg : reg;
            std::fill_n(out.data(), count, 0.);
            for (int i = 0; i < count; ++i) {
                double sum = 0;
                for (int a = 0; a < size; ++a) sum += std::max(0.f, source[a * max_hands + i]);
                tmp->reach[i] = sum > 0 ? reach[i] / sum : -reach[i] / size;
            }
            for (int a = 0; a < size; ++a) {
                for (int i = 0; i < count; ++i) {
                    const int k = a * max_hands + i;
                    double q = tmp->reach[i];
                    double next = q < 0 ? -q : q * std::max(0.f, source[k]);
                    values[0][i] = next;
                    if constexpr (!best_response) {
                        double x=avg_weight*next;
                        if (needs_scale[n.seat]) x*=avg_scale[n.seat][i];
                        avg[k]+=float(x);
                    }
                }
                walk<best_response>(n.children[a], p, r, values[0], values[1], tmp + 1);
                for (int i = 0; i < count; ++i) out[i] += values[1][i];
            }
        }
    }

    template<bool best_response>
    void traverse(int p, Values& out) {
        walk<best_response>(root, p, runouts.size() == 1 ? 0 : -1, weights[1-p], out, scratch.data());
    }

    void iterate(int t) {
        // Alternating DCFR(1.5, 0, 2), t starts at one. Add regret, then
        // discount. The equivalent t^2 weights leave the average normalized.
        // Average the root actor before its update, its opponent just after.
        double factor = t * std::sqrt(double(t));
        positive_discount = factor / (factor + 1);
        avg_weight = double(t) * t;
        Values out{};
        traverse<false>(1 - root.seat, out);
        traverse<false>(root.seat, out);
    }

    void evaluate(const State& state, SolveResult& result) {
        result.compatible_mass = mass;
        for (int p : {0, 1}) {
            Values out{};
            traverse<true>(p, out);
            double ev = 0;
            for (auto [i, a, b] : hands) {
                if (!std::isfinite(out[i]) || std::abs(out[i]) > state.initial * available[p][i] + 1e-7)
                    throw std::runtime_error("counterfactual best response outside payoff bounds");
                result.br_cfv[p][combo(a, b)] = out[i];
                ev += weights[p][i] * out[i];
            }
            result.br_ev[p] = ev / mass;
            if (!std::isfinite(result.br_ev[p]) || std::abs(result.br_ev[p]) > state.initial + 1e-7)
                throw std::runtime_error("best response outside payoff bounds");
        }
        const double gap = result.br_ev[0] + result.br_ev[1];
        if (!std::isfinite(gap) || gap < -1e-7)
            throw std::runtime_error("inconsistent best responses");
        result.error_pct = 50 * std::max(0., gap) / state.pot();
    }

    PolicyTable policy(const Node& node, bool continuation = false) const {
        PolicyTable table(1326);
        for (auto [i, x, y] : hands) {
            auto& d = table[combo(x, y)];
            if (!node.locked.empty()) {
                for (std::size_t a = 0; a < node.actions.size(); ++a)
                    d.push_back({node.actions[a], node.locked[a][i]});
                continue;
            }
            double sum = 0;
            for (int a = 0; a < int(node.actions.size()); ++a) {
                double v = average[node.offset + a * max_hands + i];
                d.push_back({node.actions[a], v});
                sum += v;
            }
            // A hand absent from our input range has zero accumulated
            // reach. Its explicit completion is check, otherwise fold.
            if (!std::isfinite(sum) || sum < 0)
                throw std::runtime_error("invalid average strategy mass");
            if (sum > 0) {
                for (auto& choice : d) choice.prob /= sum;
            } else if (weights[node.seat][i] == 0) {
                d.front().prob = 1;
            } else if (continuation) {
                // A player's own previous action may have zero reach even
                // for an in-range hand. Use the same completion as walk<true>.
                for (auto& choice : d) choice.prob = 1. / d.size();
            } else {
                throw std::runtime_error("missing average strategy mass");
            }
        }
        return table;
    }

    bool collect(const Node& node, RiverPlan& plan, std::vector<int>& prefix,
                 Clock::time_point deadline) const {
        for (std::size_t k = 0; k < node.children.size(); ++k) {
            const auto& next = node.children[k];
            if (next.type != Node::Decision) continue;
            if (Clock::now() >= deadline) return false;
            // Only checks and raises can lead to another river decision.
            const auto a = node.actions[k];
            prefix.push_back(a.kind == Kind::Check ? 0 : a.to);
            if (!plan.tables.emplace(prefix, policy(next, true)).second)
                throw std::logic_error("duplicate river prefix");
            if (!collect(next, plan, prefix, deadline)) return false;
            prefix.pop_back();
        }
        return true;
    }

    // Only the last jam response changes. Compare two strategies at that
    // information set while keeping earlier reaches and all other play fixed.
    // Direct compatible-pair sums avoid depending on the solver's BR sweeps.
    void defense(const State& parent, const PolicyTable& baseline, const PolicyTable& after_check,
                 DefenseResult& result, Clock::time_point deadline, bool optimize_mix) const {
        State jam = parent;
        jam.act({Kind::Raise, parent.max_to()});
        const Node& response = root.children.back();
        if (root.actions.back() != jam.history.back().action || response.type != Node::Decision ||
            response.seat != jam.actor || response.actions.size() != 2)
            throw std::logic_error("missing jam response");
        auto candidate = policy(response);
        State checked = parent;
        if (!parent.call()) checked.act({Kind::Check});
        const bool open = !parent.call() && !checked.terminal;
        if (baseline.size() != 1326 || (open ? after_check.size() != 1326 : !after_check.empty()))
            throw std::invalid_argument("missing or unexpected defense policy");
        auto validate = [](const State& s, const Dist& d) {
            double sum = 0;
            if (d.size() > 32) throw std::invalid_argument("oversized defense policy");
            for (std::size_t k = 0; k < d.size(); ++k) {
                auto [a, p] = d[k];
                if (!s.legal(a) || !std::isfinite(p) || p < 0 || p > 1)
                    throw std::invalid_argument("invalid defense probability or action");
                for (std::size_t l = 0; l < k; ++l)
                    if (d[l].action == a) throw std::invalid_argument("duplicate defense action");
                sum += p;
            }
            if (std::abs(sum-1) > 1e-9) throw std::invalid_argument("incomplete defense policy");
        };
        const int attacker = parent.actor, defender = 1 - attacker;
        const double ours = parent.initial - parent.stack[defender];
        const double theirs = parent.initial - parent.stack[attacker];
        std::array<int, max_hands> rank{};
        Values old_fold{}, new_fold{};
        // Slot zero is a check-back. Every public bet size gets its own
        // information set where the attacker can call or fold after checking.
        std::vector<int> amounts{0};
        std::vector<std::vector<std::pair<int,double>>> replies(count);
        for (auto [i,a,b] : hands) {
            const int id = combo(a,b);
            rank[i] = rank7({a,b}, parent.board);
            validate(jam, baseline[id]);
            if (!weights[defender][i] || !available[defender][i]) candidate[id] = baseline[id];
            validate(jam, candidate[id]);
            old_fold[i] = prob(baseline[id], {Kind::Fold});
            new_fold[i] = prob(candidate[id], {Kind::Fold});
            if (!open) continue;
            validate(checked, after_check[id]);
            for (auto [act, p] : after_check[id]) {
                if (!p) continue;
                auto it = std::find(amounts.begin(), amounts.end(), act.to);
                const int slot = int(it - amounts.begin());
                if (it == amounts.end()) amounts.push_back(act.to);
                replies[i].emplace_back(slot, p);
            }
        }
        struct Reply { double reach = 0, net_wins = 0; };
        std::vector<Reply> sums(amounts.size());
        std::vector<jam::Line> lines;
        std::vector<double> compatible_mass;
        lines.reserve(count);
        compatible_mass.reserve(count);
        for (auto a : hands) {
            if (Clock::now() >= deadline) return;
            const int j = a.index;
            if (!weights[attacker][j] || !available[attacker][j]) continue;
            std::fill(sums.begin(), sums.end(), Reply{});
            double net_wins = 0, old_jam = 0, new_jam = 0, old_folds = 0, new_folds = 0;
            for (auto d : hands) {
                const int i = d.index;
                const double w = weights[defender][i];
                if (!w || d.a==a.a || d.a==a.b || d.b==a.a || d.b==a.b) continue;
                const double sign = (rank[j] > rank[i]) - (rank[j] < rank[i]);
                const double showdown = sign * parent.initial;
                old_jam += w * (showdown + old_fold[i] * (ours - showdown));
                new_jam += w * (showdown + new_fold[i] * (ours - showdown));
                old_folds += w * old_fold[i];
                new_folds += w * new_fold[i];
                net_wins += w * sign;
                if (open) for (auto [slot, p] : replies[i]) {
                    sums[slot].reach += w * p;
                    sums[slot].net_wins += w * p * sign;
                }
            }
            // No max until the defender's hidden cards have been summed.
            // Non-jam bets by the attacker and re-raises after a check are
            // omitted. This guard does not measure their continuation values.
            const double compatible = available[attacker][j];
            double passive = ours * net_wins;
            if (parent.call()) passive = std::max(passive, -theirs * compatible);
            if (open) {
                passive = ours * sums[0].net_wins;
                for (std::size_t k = 1; k < sums.size(); ++k)
                    passive += std::max(-theirs * sums[k].reach,
                                        (ours + amounts[k]) * sums[k].net_wins);
            }
            const double factor = weights[attacker][j] / mass;
            auto record = [&](DefenseRisk& risk, double ev, double folds) {
                const double br = std::max(passive, ev);
                risk.br_chips += factor * br;
                risk.jam_chips += factor * ev;
                risk.fold_prob += factor * folds;
                return br;
            };
            lines.push_back({passive, old_jam, new_jam, factor});
            compatible_mass.push_back(compatible);
            const double old_br = record(result.baseline, old_jam, old_folds);
            const double new_br = record(result.candidate, new_jam, new_folds);
            result.worst_br_increase_chips = std::max(result.worst_br_increase_chips,
                                                      (new_br - old_br) / compatible);
        }
        if (Clock::now() >= deadline) return;
        // A purely diagnostic, zero-equity bluff at the range-average fold
        // rate. The risk is the full remaining stack, including any call.
        // Blockers can give individual bluffs very different fold equity.
        result.raw_br_chips=result.candidate.br_chips;
        result.bound_chips=result.raw_bound_chips=jam::evaluate(lines,1).from_base;
        const double risk = parent.stack[attacker];
        const bool overfold = result.baseline.fold_prob * (parent.pot() + risk) > risk;
        if (overfold && result.candidate.br_chips < result.baseline.br_chips - 1e-5 &&
            result.candidate.jam_chips <= result.baseline.jam_chips) {
            // Preserve the v1.2 acceptance gate. Never expand coverage by
            // tuning on an observed hand. A single x governs the entire table.
            const double x = optimize_mix ? jam::optimum(lines) : 1.;
            if (x>0 && x<1) {
                const auto value=jam::evaluate(lines,x);
                const auto mixed_jam=std::lerp(result.baseline.jam_chips,result.candidate.jam_chips,x);
                if (value.br < result.raw_br_chips-1e-7 && value.from_base <= result.raw_bound_chips &&
                    mixed_jam <= result.baseline.jam_chips) {
                    result.mix=x;
                    result.candidate.br_chips=value.br;
                    result.candidate.jam_chips=mixed_jam;
                    result.candidate.fold_prob=std::lerp(result.baseline.fold_prob,result.candidate.fold_prob,x);
                    result.bound_chips=value.from_base;
                    result.from_full_bound_chips=value.from_full;
                    result.worst_br_increase_chips=0;
                    for (std::size_t k=0;k<lines.size();++k) {
                        const auto& row=lines[k];
                        result.worst_br_increase_chips=std::max(result.worst_br_increase_chips,
                            (row.value(x)-row.value(0))/compatible_mass[k]);
                    }
                    for (const auto& hand:hands) {
                        const int i=hand.index, id=combo(hand.a,hand.b);
                        if (!weights[defender][i] || !available[defender][i]) continue;
                        const double f=std::lerp(old_fold[i],new_fold[i],x);
                        candidate[id]={{{Kind::Fold},f},{{Kind::Call},1-f}};
                        validate(jam,candidate[id]);
                    }
                }
            }
            if (Clock::now() >= deadline) return;
            result.status = "ok";
            result.table = std::move(candidate);
        } else result.status = "risk_rejected";
    }
};

SolveResult run_solver(const State& state, const Ranges& ranges, int budget_ms, int iterations,
                       double target_pct, bool wide, RiverPlan* plan = nullptr,
                       const Extension* path = nullptr, DefenseResult* defense = nullptr,
                       const PolicyTable& baseline = {}, const PolicyTable& after_check = {}, bool optimize_mix = true) {
    if (iterations < 1 || !std::isfinite(target_pct) || target_pct < 0)
        throw std::invalid_argument("invalid solver limits");
    SolveResult result;
    result.status = "timeout";
    if (budget_ms <= 0) return result;
    const auto deadline = Clock::now() + std::chrono::milliseconds(budget_ms);
    Solver solver(state, ranges, wide, path);
    if (Clock::now() >= deadline) return result;
    for (int t = 1; t <= iterations; ++t) {
        const auto start = Clock::now();
        solver.iterate(t);
        result.iterations = t;
        const auto elapsed = Clock::now() - start;
        const bool last = t == iterations || Clock::now() + elapsed * 3 >= deadline;
        if (!last && (!target_pct || t % 16 != 0)) continue;
        solver.evaluate(state, result);
        if (target_pct > 0 && result.error_pct <= target_pct) {
            result.status = "ok";
            break;
        }
        if (t == iterations) {
            result.status = "iteration_limit";
            break;
        }
        if (last || Clock::now() + elapsed * 3 >= deadline) break;
    }
    result.table = solver.policy(solver.root);
    if (Clock::now() >= deadline) result.status = "timeout";
    if (plan) {
        std::vector<int> prefix;
        if (result.status != "timeout") {
            plan->origin = state;
            plan->tables.emplace(prefix, result.table);
            if (!solver.collect(solver.root, *plan, prefix, deadline) || Clock::now() >= deadline)
                result.status = "timeout";
        }
        if (result.status == "timeout") {
            plan->tables.clear();
            result.table.clear();
        }
    }
    if (defense && result.status == "ok")
        solver.defense(state, baseline, after_check, *defense, deadline, optimize_mix);
    return result;
}

void validate_river_root(const State& state) {
    state.validate();
    if (state.terminal || state.street != 3 ||
        std::any_of(state.history.begin(), state.history.end(), [](const Event& e) { return e.street == 3; }))
        throw std::invalid_argument("expected a live river before either player has acted");
}
} // namespace

SolveResult solve(const State& state, const Ranges& ranges, int budget_ms, int iterations,
                  double target_pct, bool wide) {
    return run_solver(state, ranges, budget_ms, iterations, target_pct, wide);
}

RiverPlan solve_river_plan(const State& state, const Ranges& ranges, int budget_ms,
                           int iterations, double target_pct, bool wide) {
    validate_river_root(state);
    RiverPlan plan;
    plan.root = run_solver(state, ranges, budget_ms, iterations, target_pct, wide, &plan);
    return plan;
}

RiverPlan extend_river_plan(const State& root, const Ranges& ranges, const State& current,
                            const RiverPlan& prior, int budget_ms, int iterations, double target_pct) {
    validate_river_root(root);
    current.validate();
    const auto& h = current.history;
    if (current.terminal || current.street != 3 || current.button != root.button ||
        current.initial != root.initial || current.board != root.board ||
        h.size() <= root.history.size() || !std::equal(root.history.begin(), root.history.end(), h.begin()) ||
        h.back().action.kind != Kind::Raise || !current.stack[1-current.actor])
        throw std::invalid_argument("expected a non-all-in bet on the same river");
    if (std::count_if(h.begin() + root.history.size(), h.end(),
                      [](const Event& e) { return e.action.kind == Kind::Raise; }) > 3)
        throw std::invalid_argument("too many non-all-in river bets");
    if ((!prior.tables.empty() || h.size() > root.history.size() + 1) && prior.origin != root)
        throw std::invalid_argument("missing or mismatched river plan");
    const Extension path{current, prior};
    RiverPlan plan;
    plan.root = run_solver(root, ranges, budget_ms, iterations, target_pct, true, &plan, &path);
    return plan;
}

DefenseResult solve_jam_defense(const State& parent, const Ranges& ranges,
                                const PolicyTable& baseline, const PolicyTable& after_check,
                                int budget_ms, int iterations, double target_pct, bool wide, JamPolicy policy) {
    parent.validate();
    if (parent.initial != 10000 || parent.street != 3 ||
        !parent.legal({Kind::Raise, parent.max_to()}))
        throw std::invalid_argument("expected live HU100 river before jam");
    DefenseResult result;
    result.status = "timeout";
    if (!first_river_decision(parent)) {
        result.status = "prior_river_action";
        return result;
    }
    // When the attacker faces a bet, the defender's earlier bet-size
    // likelihood matters. The native range may disagree with a projection
    // that pools sizes. Keep v1.2's response to raises for every board.
    const bool optimize_mix = policy==JamPolicy::MixAll ||
        (policy==JamPolicy::OpenJam && parent.call()==0);
    result.parent = run_solver(parent, ranges, budget_ms, iterations, target_pct, wide,
                               nullptr, nullptr, &result, baseline, after_check, optimize_mix);
    if (result.parent.status != "ok") result.status = result.parent.status;
    return result;
}
} // namespace hu
