#include "multi/betting.hpp"

#include <limits>
#include <numeric>

namespace multi {

int Betting::next(int from, Seats seats) const {
    for (int offset = 1; offset <= max_seats; ++offset) {
        int i = (from + offset) % max_seats;
        if (seats[i]) return i;
    }
    throw std::logic_error("no eligible seat");
}

Betting::Betting(const Start& s)
    : button_(s.button), big_(s.big), target_(s.big), increment_(s.big),
      dealt(s.dealt), live(dealt), stack(s.stack) {
    if (dealt.count() < 2 || button_ < 0 || button_ >= max_seats || !dealt[button_] ||
        s.small <= 0 || big_ <= s.small || s.ante_each < 0)
        throw std::invalid_argument("invalid lineup or forced bets");
    if (*std::min_element(stack.begin(), stack.end()) < 0 ||
        std::accumulate(stack.begin(), stack.end(), std::int64_t{}) > std::numeric_limits<int>::max())
        throw std::invalid_argument("invalid chip inventory");
    const int sb = dealt.count() == 2 ? button_ : next(button_, dealt);
    const int bb = next(sb, dealt);
    for (int i = 0; i < max_seats; ++i) if (dealt[i]) {
        const int blind = i == sb ? s.small : i == bb ? big_ : 0;
        // Do not invent priority rules for a stack shorter than its posts.
        if (!stack[i] || stack[i] - blind < s.ante_each)
            throw std::invalid_argument("short forced post needs room rules");
        pay(i, s.ante_each);
        bet[i] = 0; // ante contributes to the pot, never to the price to call
        pay(i, blind);
    }
    advance(bb);
}

void Betting::pay(int i, int n) {
    stack[i] -= n;
    bet[i] += n;
    paid[i] += n;
    pot += n;
}

int Betting::call() const {
    if (done()) throw std::logic_error("betting closed");
    return std::min(stack[actor], target_ - bet[actor]);
}

int Betting::max_to() const {
    if (done()) throw std::logic_error("betting closed");
    return stack[actor] + bet[actor];
}

int Betting::min_to() const {
    return static_cast<int>(std::min<std::int64_t>(max_to(), std::int64_t(target_) + increment_));
}

bool Betting::can_raise() const {
    if (done() || max_to() <= target_ || target_ < reopen_[actor]) return false;
    for (int i = 0; i < max_seats; ++i)
        if (live[i] && i != actor && stack[i] + bet[i] > target_) return true;
    return false;
}

void Betting::act(int seat, hu::Action a) {
    using hu::Kind;
    if (done() || seat != actor) throw std::invalid_argument("out of turn");
    if (a.kind == Kind::Raise) {
        if (!can_raise() || a.to < min_to() || a.to > max_to())
            throw std::invalid_argument("illegal raise");
        increment_ = std::max(increment_, a.to - target_);
        target_ = a.to;
        pay(seat, target_ - bet[seat]);
    } else if (!a.to && a.kind == Kind::Fold && call() > 0) {
        live.reset(seat);
    } else if (!a.to && ((a.kind == Kind::Check && !call()) || (a.kind == Kind::Call && call()))) {
        pay(seat, call());
    } else {
        throw std::invalid_argument("illegal fold, check or call");
    }
    acted_.set(seat);
    reopen_[seat] = std::int64_t(target_) + increment_;
    advance(seat);
}

void Betting::advance(int from) {
    Seats active, pending;
    for (int i = 0; i < max_seats; ++i)
        if (live[i] && stack[i]) active.set(i);
    for (int i = 0; i < max_seats; ++i)
        if (active[i] && (bet[i] < target_ || (!acted_[i] && active.count() > 1))) pending.set(i);
    if (live.count() > 1 && pending.any()) {
        actor = next(from, pending);
        return;
    }

    // Return only this street's unmatched portion, before computing rake.
    int high = static_cast<int>(std::max_element(bet.begin(), bet.end()) - bet.begin());
    int covered = 0;
    for (int i = 0; i < max_seats; ++i) if (i != high) covered = std::max(covered, bet[i]);
    const int refund = bet[high] - covered;
    returned[high] += refund;
    pay(high, -refund);
    if (live.count() == 1 || active.count() < 2 || street == 3) {
        actor = -1;
        return;
    }
    ++street;
    actor = next(button_, active);
    acted_.reset();
    bet.fill(0);
    reopen_.fill(0);
    target_ = 0;
    increment_ = big_;
}

std::vector<Pot> Betting::matched_pots() const {
    if (!done()) throw std::logic_error("open betting");
    std::array<Contribution, max_seats> all{};
    for (int i = 0; i < max_seats; ++i) all[i] = {paid[i], !live[i]};
    return pots(all);
}

} // namespace multi
