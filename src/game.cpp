#include "hu/game.hpp"

#include <algorithm>
#include <bit>
#include <limits>
#include <numeric>
#include <random>
#include <stdexcept>

namespace hu {
namespace {

constexpr std::string_view ranks = "23456789TJQKA";
constexpr std::string_view suits = "cdhs";
constexpr int big_blind = 100;

void add_card(std::uint64_t& seen, Card c) {
    if (c < 0 || c >= 52) throw std::invalid_argument("card outside deck");
    const auto bit = std::uint64_t{1} << c;
    if (seen & bit) throw std::invalid_argument("duplicate card");
    seen |= bit;
}

// Rank masks use bits 2..14. For a straight the ace may also occupy bit 1.
int highest(unsigned mask) {
    return static_cast<int>(std::bit_width(mask)) - 1;
}

int straight(unsigned mask) {
    mask |= (mask >> 13) & 2u;
    const auto adjacent = mask & (mask << 1);
    return highest(adjacent & (adjacent << 2) & (mask << 4));
}

int score(int category, int first, int second = 0) {
    return (category << 20) | (first << 16) | (second << 12);
}

// Add the n highest distinct kickers to the remaining score fields.
int kickers(unsigned mask, int n, int shift) {
    int value = 0;
    for (; n > 0; --n, shift -= 4) {
        const int high = highest(mask);
        value |= high << shift;
        mask ^= 1u << high;
    }
    return value;
}

template <std::size_t N>
int evaluate(const std::array<Card, N>& cards) {
    static_assert(N == 5 || N == 7);
    std::uint64_t seen = 0;
    unsigned singles = 0, pairs = 0, trips = 0, quads = 0;
    unsigned suited[4]{};
    for (Card c : cards) {
        add_card(seen, c);
        const unsigned bit = 1u << (c % 13 + 2);
        suited[c / 13] |= bit;
        // Each mask includes ranks occurring at least that many times.
        quads |= trips & bit;
        trips |= pairs & bit;
        pairs |= singles & bit;
        singles |= bit;
    }
    // In at most seven cards a flush cannot coexist with quads or a full house.
    for (auto suit : suited) {
        if (std::popcount(suit) < 5) continue;
        const int top = straight(suit);
        if (top > 0) return score(8, top);
        return score(5, 0) | kickers(suit, 5, 16);
    }
    if (quads) return score(7, highest(quads), highest(singles ^ quads));
    if (trips) {
        const int top = highest(trips);
        const unsigned rest = pairs ^ (1u << top);
        if (rest) return score(6, top, highest(rest));
    }
    const int top = straight(singles);
    if (top > 0) return score(4, top);
    if (trips) return score(3, highest(trips)) | kickers(singles ^ trips, 2, 12);
    if (pairs) {
        const int first = highest(pairs);
        const unsigned rest = pairs ^ (1u << first);
        if (rest) {
            const int second = highest(rest);
            const unsigned others = singles ^ (1u << first) ^ (1u << second);
            return score(2, first, second) | (highest(others) << 8);
        }
        return score(1, first) | kickers(singles ^ pairs, 3, 12);
    }
    return kickers(singles, 5, 16);
}

} // namespace

Card card(std::string_view s) {
    if (s.size() != 2) throw std::invalid_argument("expected card like As or Td");
    const auto r = ranks.find(s[0]), suit = suits.find(s[1]);
    if (r == ranks.npos || suit == suits.npos) throw std::invalid_argument("invalid card");
    return static_cast<Card>(13 * suit + r);
}

std::string name(Card c) {
    if (c < 0 || c >= 52) throw std::invalid_argument("card outside deck");
    return {ranks[c % 13], suits[c / 13]};
}

int rank5(const std::array<Card, 5>& cards) { return evaluate(cards); }

int rank7(Hand hand, const Board& board) {
    if (board.size() != 5) throw std::invalid_argument("expected five board cards");
    return evaluate<7>({hand[0], hand[1], board[0], board[1], board[2], board[3], board[4]});
}

std::string describe(Action a) {
    switch (a.kind) {
        case Kind::Fold: return "fold";
        case Kind::Check: return "check";
        case Kind::Call: return "call";
        case Kind::Raise: return "raise-to " + std::to_string(a.to);
    }
    throw std::invalid_argument("unknown action");
}

State State::start(int button, int initial) {
    if (button != 0 && button != 1) throw std::invalid_argument("invalid button");
    if (initial < big_blind || initial > std::numeric_limits<int>::max() / 2)
        throw std::invalid_argument("invalid initial stack");
    State state;
    state.button = state.actor = button;
    state.initial = initial;
    state.bet[button] = big_blind / 2;
    state.bet[1 - button] = big_blind;
    for (int i : {0, 1}) state.stack[i] = initial - state.bet[i];
    return state;
}

State State::replay(const Board& visible, const std::vector<Event>& events, int button, int initial) {
    State state = start(button, initial);
    for (const auto& event : events) {
        if (event.seat != state.actor || event.street != state.street)
            throw std::invalid_argument("out-of-turn event");
        const auto expected = static_cast<std::size_t>(state.board_size());
        if (visible.size() < expected) throw std::invalid_argument("incomplete board");
        if (state.board.size() != expected)
            state.reveal(Board(visible.begin(), visible.begin() + expected));
        state.act(event.action);
        if (state.history.back().paid != event.paid)
            throw std::invalid_argument("event payment mismatch");
    }
    state.reveal(visible);
    return state;
}

void State::validate() const {
    if (*this != replay(board, history, button, initial))
        throw std::invalid_argument("state inconsistent with history");
}

int State::board_size() const {
    return street == 0 ? 0 : street + 2;
}

void State::reveal(const Board& visible) {
    if (static_cast<int>(visible.size()) != board_size() ||
        visible.size() < board.size() || !std::equal(board.begin(), board.end(), visible.begin()))
        throw std::invalid_argument("wrong board size or changed prefix");
    std::uint64_t seen = 0;
    for (Card c : visible) add_card(seen, c);
    board = visible;
}

int State::max_to() const {
    return std::min(bet[0] + stack[0], bet[1] + stack[1]);
}

int State::min_to() const {
    return std::min(max_to(), bet[1 - actor] + last_raise);
}

bool State::legal(Action a) const {
    if (terminal || static_cast<int>(board.size()) != board_size()) return false;
    if (a.kind != Kind::Raise && a.to != 0) return false;
    switch (a.kind) {
        case Kind::Fold: return call() > 0;
        case Kind::Check: return call() == 0;
        case Kind::Call: return call() > 0;
        case Kind::Raise:
            return a.to > bet[1 - actor] && a.to >= min_to() && a.to <= max_to();
    }
    return false;
}

void State::act(Action a) {
    if (!legal(a)) throw std::invalid_argument("illegal action");
    const int other = 1 - actor;
    const int paid = a.kind == Kind::Raise ? a.to - bet[actor]
                     : a.kind == Kind::Call ? call() : 0;
    // Before the first voluntary action of a street both players retain
    // the right to act. In particular, a limp leaves the BB its option.
    const bool first = history.empty() || history.back().street != street;
    history.push_back({actor, street, a, paid});
    stack[actor] -= paid;
    bet[actor] += paid;

    if (a.kind == Kind::Fold) {
        folded = actor;
        terminal = true;
    } else if (a.kind == Kind::Raise) {
        last_raise = std::max(last_raise, a.to - bet[other]);
        actor = other;
    } else if (stack[0] == 0 || stack[1] == 0) {
        street = 3;
        terminal = true;
    } else if (first) {
        actor = other;
    } else if (street == 3) {
        terminal = true;
    } else {
        ++street;
        actor = 1 - button;
        bet = {0, 0};
        last_raise = big_blind;
    }
}

int State::payoff(int seat, const std::array<Hand, 2>& hands) const {
    if (seat != 0 && seat != 1) throw std::invalid_argument("invalid seat");
    if (!terminal) throw std::logic_error("hand is still live");
    // The excess over the opponent's commitment returns to the bettor.
    const int matched = initial - std::max(stack[0], stack[1]);
    if (folded >= 0) return folded == seat ? -matched : matched;
    std::uint64_t seen = 0;
    for (const auto& hand : hands)
        for (Card c : hand) add_card(seen, c);
    const int hero = rank7(hands[seat], board);
    const int villain = rank7(hands[1 - seat], board);
    return hero > villain ? matched : hero < villain ? -matched : 0;
}

Deal Deal::from_seed(std::uint64_t seed) {
    std::mt19937_64 rng(seed);
    std::array<Card, 52> deck;
    std::iota(deck.begin(), deck.end(), 0);
    // Partial Fisher-Yates. Explicit rejection sampling keeps the same
    // sequence across C++ standard libraries without modulo bias.
    for (int i = 0; i < 9; ++i) {
        const std::uint64_t n = deck.size() - i;
        std::uint64_t x;
        do { x = rng(); } while (x < -n % n);
        std::swap(deck[i], deck[i + x % n]);
    }
    Deal deal;
    deal.hands = {Hand{deck[0], deck[2]}, Hand{deck[1], deck[3]}};
    deal.board.assign(deck.begin() + 4, deck.begin() + 9);
    return deal;
}

} // namespace hu
