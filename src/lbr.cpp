#include "hu/lbr.hpp"
#include "hu/range.hpp"

#include <algorithm>
#include <list>

namespace hu {
namespace {

std::vector<Action> candidates(const State& s, bool aggressive) {
    std::vector<Action> actions;
    if (s.call()) actions.push_back({Kind::Fold});
    actions.push_back({s.call() ? Kind::Call : Kind::Check});

    // Honor the same continuation evaluated on the first river decision.
    for (const auto& e : s.history)
        if (e.street == 3 && e.seat == s.actor) return actions;
    if (!s.legal({Kind::Raise, s.max_to()})) return actions;

    auto offer = [&](int to) {
        const Action a{Kind::Raise, std::clamp(to, s.min_to(), s.max_to())};
        if (std::find(actions.begin(), actions.end(), a) == actions.end()) actions.push_back(a);
    };
    auto fraction = [&](double f) {
        offer(s.bet[1-s.actor] + int(std::lround((s.pot() + s.call()) * f)));
    };
    if (aggressive) {
        offer(s.min_to());
        fraction(1. / 3);
        fraction(1.5);
    }
    fraction(.75);
    offer(s.max_to());
    return actions;
}

struct Reply {
    Action action;
    double mass = 0;
    double net_wins = 0;
};

// Net chips for the whole hand. Each public reply induces its own posterior.
// A call/fold decision is made once per bet size, after summing hidden hands.
double value(const State& child, int hero, const Range& reach, const Range& sign,
             const PolicyTable& policy) {
    std::vector<Reply> replies;
    for (int id = 0; id < 1326; ++id) {
        if (!reach[id]) continue;
        for (const auto& [action, p] : policy[id]) {
            auto it = std::find_if(replies.begin(), replies.end(), [&](const auto& reply) {
                return reply.action == action;
            });
            if (it == replies.end()) {
                replies.push_back({action});
                it = replies.end() - 1;
            }
            const double mass = reach[id] * p;
            it->mass += mass;
            it->net_wins += mass * sign[id];
        }
    }
    const int ours = child.initial - child.stack[hero];
    const int theirs = child.initial - child.stack[1-hero];
    double ev = 0;
    for (const auto& [action, mass, wins] : replies) {
        if (action.kind == Kind::Fold) ev += mass * theirs;
        else if (action.kind == Kind::Raise) {
            const int called = theirs + action.to - child.bet[1-hero];
            ev += std::max(-ours * mass, called * wins);
        } else ev += ours * wins; // opponent calls or checks back
    }
    return ev;
}

} // namespace

struct Lbr::Impl {
    struct Cached { State state; PolicyTable table; };
    River& opponent;
    std::list<Cached> cache;
    bool interpolated = false;

    explicit Impl(River& model) : opponent(model) {}

    // Private hands and posterior weights never enter this cache. Each entry
    // depends on the full public prefix and on this instance's frozen model.
    const PolicyTable& lookup(const State& s) {
        for (auto i = cache.begin(); i != cache.end(); ++i) {
            if (i->state != s) continue;
            cache.splice(cache.begin(), cache, i);
            return cache.front().table;
        }
        cache.push_front({s, opponent.predict_all(s, 32)});
        if (cache.size() > 48) cache.pop_back();
        return cache.front().table;
    }

    Dist respond(const State& s, Hand hand, bool aggressive) {
        s.validate();
        if (s.terminal || s.street != 3) throw std::invalid_argument("expected a live river decision");
        const int score = rank7(hand, s.board); // validates the visible hand
        const int hero = s.actor;
        Range reach{}, sign{};
        reach.fill(1);
        bool approximate = false;
        State prefix = State::start(s.button, s.initial);
        for (const auto& e : s.history) {
            if (prefix.board.size() != std::size_t(prefix.board_size()))
                prefix.reveal(Board(s.board.begin(), s.board.begin() + prefix.board_size()));
            if (prefix.actor != hero) approximate |= condition(reach, prefix, lookup(prefix), e.action);
            prefix.act(e.action);
        }
        auto unavailable = s.board;
        unavailable.insert(unavailable.end(), hand.begin(), hand.end());
        normalize(reach, unavailable);
        double equity = 0;
        for (int i = 0; i < 1326; ++i) {
            if (!reach[i]) continue;
            int other = rank7(hand_of(i), s.board);
            sign[i] = (score > other) - (score < other);
            equity += sign[i] * reach[i];
        }

        Action best;
        double best_ev = -INFINITY;
        for (Action action : candidates(s, aggressive)) {
            State child = s;
            child.act(action);
            double ev;
            if (!child.terminal) ev = value(child, hero, reach, sign, lookup(child));
            else if (action.kind == Kind::Fold) ev = -(s.initial - s.stack[hero]);
            else ev = (s.initial - child.stack[hero]) * equity;
            if (!std::isfinite(ev)) throw std::runtime_error("non-finite local response value");
            if (ev > best_ev) {
                best = action;
                best_ev = ev;
            }
        }
        interpolated = approximate;
        return {{best, 1.}};
    }
};

Lbr::Lbr(River& model) : impl(std::make_unique<Impl>(model)) {}
Lbr::~Lbr() = default;
Dist Lbr::respond(const State& s, Hand hand, bool aggressive) {
    return impl->respond(s, hand, aggressive);
}
bool Lbr::approximate() const { return impl->interpolated; }

} // namespace hu
