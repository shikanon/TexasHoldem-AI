#pragma once

#include <array>
#include <cstdint>
#include <string>
#include <string_view>
#include <vector>

namespace hu {

using Card = int; // suit * 13 + rank, suits cdhs, ranks 23456789TJQKA
using Hand = std::array<Card, 2>;
using Board = std::vector<Card>;
Card card(std::string_view);
std::string name(Card);

// Scores compare in ascending order. Bits 20..23 are the hand class
// (0 = high card, ..., 8 = straight flush). Lower bits break ties.
int rank5(const std::array<Card, 5>& cards);
int rank7(Hand hand, const Board& board);

enum class Kind : int { Fold, Check, Call, Raise };
struct Action {
    Kind kind = Kind::Check;
    int to = 0; // Raise only, total this street, including earlier bets
    bool operator==(const Action&) const = default;
};
std::string describe(Action);

struct Event {
    int seat, street;
    Action action;
    int paid; // chips moved by this action
    bool operator==(const Event&) const = default;
};

// Public betting state. Only the dealer owns the private cards and runout.
// The default constructor creates a 100BB hand with seat 0 on the button.
struct State {
    int button = 0, actor = 0, street = 0; // 0 preflop, 1 flop, 2 turn, 3 river
    int initial = 10000;
    std::array<int, 2> stack{9950, 9900}, bet{50, 100};
    int last_raise = 100; // last full raise increment, resets to 1BB each street
    int folded = -1;
    bool terminal = false;
    Board board;
    std::vector<Event> history;

    // Gross commitments, before returning any unmatched bet and paying out.
    int pot() const { return 2 * initial - stack[0] - stack[1]; }
    int call() const { return bet[1 - actor] - bet[actor]; }
    int min_to() const; // legal raise-to clipped for short all-in
    int max_to() const;
    bool legal(Action a) const;
    static State start(int button = 0, int initial = 10000);
    // Rebuild using only the public prefix. Reject incomplete boards, extra
    // future cards, out-of-turn events and discrepancies in chips moved.
    static State replay(const Board& visible, const std::vector<Event>& events,
                        int button = 0, int initial = 10000);
    void validate() const;
    bool operator==(const State&) const = default;
    void act(Action a);
    int board_size() const; // expected public cards, 0/3/4/5
    // Supply the full visible prefix after changing streets. A called
    // all-in jumps to the river and requires a five-card board for payoff.
    void reveal(const Board& visible);
    int payoff(int seat, const std::array<Hand, 2>& hands) const; // net chips
};

struct Deal {
    std::array<Hand, 2> hands;
    Board board;
    static Deal from_seed(std::uint64_t seed);
};

} // namespace hu
