#include "hu/game.hpp"

#include <algorithm>
#include <array>
#include <iostream>
#include <limits>
#include <random>
#include <stdexcept>
#include <string>
#include <utility>

namespace {
using namespace hu;
constexpr Action call{Kind::Call}, check{Kind::Check}, fold{Kind::Fold};
constexpr Action raise(int to) { return {Kind::Raise, to}; }

#define REQUIRE(expr) do { \
    if (!(expr)) throw std::runtime_error(std::string(__FILE__) + ":" + \
        std::to_string(__LINE__) + ": " #expr); \
} while (false)

template<class F>
void rejects(F f) {
    try { f(); }
    catch (const std::logic_error&) { return; }
    throw std::runtime_error("invalid input accepted");
}

using Five = std::array<Card, 5>;
using Seven = std::array<Card, 7>;

// Independent oracle. Sort cards, then sort runs by multiplicity and
// rank. Only the final score representation is shared with the engine.
int reference5(const Five& cards) {
    std::array<int, 5> r{};
    bool flush = true;
    for (int i = 0; i < 5; ++i) {
        flush &= cards[i] / 13 == cards[0] / 13;
        r[i] = 2 + cards[i] % 13;
    }
    std::sort(r.begin(), r.end());
    std::array<std::pair<int, int>, 5> groups{};
    int count = 0;
    for (int i = 0; i < 5;) {
        int j = i + 1;
        while (j < 5 && r[j] == r[i]) ++j;
        groups[count++] = {j - i, r[i]};
        i = j;
    }
    int category = 0;
    if (count == 5) {
        const bool wheel = r == std::array<int, 5>{2, 3, 4, 5, 14};
        if (r[4] - r[0] == 4 || wheel)
            return (flush ? 8 : 4) * 0x100000 + (wheel ? 5 : r[4]) * 0x10000;
        if (flush) category = 5;
    } else {
        std::sort(groups.begin(), groups.end());
        if (groups[4].first == 4) category = 7;
        else if (groups[4].first == 3) category = count == 2 ? 6 : 3;
        else category = count == 3 ? 2 : 1;
    }
    int value = category;
    for (int i = 4; i >= 0; --i) value = value * 16 + groups[i].second;
    return value;
}

int reference7(Hand hand, const Board& board) {
    Seven cards{hand[0], hand[1]};
    std::copy(board.begin(), board.end(), cards.begin() + 2);
    int best = 0;
    for (int i = 0; i < 6; ++i) {
        for (int j = i + 1; j < 7; ++j) {
            Five left{};
            int n = 0;
            for (int k = 0; k < 7; ++k)
                if (k != i && k != j) left[n++] = cards[k];
            best = std::max(best, reference5(left));
        }
    }
    return best;
}

void check_cards() {
    for (int i = 0; i < 52; ++i) REQUIRE(card(name(i)) == i);
    REQUIRE(card("2c") == 0 && card("As") == 51);
    for (const char* bad : {"", "s", "10c", "1s", "As ", "3x"})
        rejects([&] { card(bad); });
    rejects([] { name(-1); });
    rejects([] { name(52); });
    rejects([] { rank7({1, 2}, {3, 4, 5, 6}); });
    rejects([] { rank7({1, 2}, {2, 3, 4, 5, 6}); });
    rejects([] { rank7({1, 2}, {3, 4, 5, 6, 52}); });
    rejects([] { rank5({1, 1, 2, 3, 4}); });

    std::array<int, 9> counts{};
    for (int a = 0; a < 48; ++a)
        for (int b = a + 1; b < 49; ++b)
            for (int c = b + 1; c < 50; ++c)
                for (int d = c + 1; d < 51; ++d)
                    for (int e = d + 1; e < 52; ++e) {
                        Five cards{a, b, c, d, e};
                        const int value = rank5(cards);
                        REQUIRE(value == reference5(cards));
                        ++counts.at(value >> 20);
                    }
    const std::array<int, 9> expected{
        1'302'540, 1'098'240, 123'552, 54'912, 10'200, 5'108, 3'744, 624, 40
    };
    REQUIRE(counts == expected);
    std::cout << "five-card class counts:";
    for (auto n : counts) std::cout << ' ' << n;
    std::cout << '\n';

    // Rare ties and overlaps, including a flush plus an off-suit straight,
    // double trips, third-pair kicker, a six-card straight and a wheel.
    for (const char* pattern : {
        "As2s3s4s5s8sKd", "Ah2d3s4s5c9sQs", "2c3c4c5c6c7c8c", "AsKsQsJs9sTh8s",
        "AsAdAhKsKdKh3c", "2s2h3s3d4s4d5c", "2c2s2h2dAsKsJs", "TcJcQcKcAcKhAs"
    }) {
        std::string_view s(pattern);
        Hand h{card(s.substr(0, 2)), card(s.substr(2, 2))};
        Board board;
        for (int i = 4; i < 14; i += 2) board.push_back(card(s.substr(i, 2)));
        REQUIRE(rank7(h, board) == reference7(h, board));
    }
    for (int seed = 0; seed < 50'000; ++seed) {
        const Deal deal = Deal::from_seed(seed);
        REQUIRE(deal.board.size() == 5);
        std::array<bool, 52> seen{};
        for (Card c : deal.board) REQUIRE(!std::exchange(seen.at(c), true));
        for (Hand h : deal.hands) {
            for (Card c : h) REQUIRE(!std::exchange(seen.at(c), true));
            const int result = rank7(h, deal.board);
            REQUIRE(result == reference7(h, deal.board));
            std::swap(h[0], h[1]);
            REQUIRE(result == rank7(h, deal.board));
        }
    }
    std::cout << "seven-card scores vs 21 five-card subsets: 100000 random + 8 fixtures\n";
}

void check_betting() {
    rejects([] { State::start(2); });
    rejects([] { State::start(0, 99); });
    rejects([] { State::start(0, std::numeric_limits<int>::max()); });
    const std::array<Hand, 2> hands{Hand{card("As"), card("Ah")}, Hand{card("Ks"), card("Kh")}};
    Board runout{card("2c"), card("4d"), card("6s"), card("8h"), card("Tc")};
    auto s = State::start();
    REQUIRE(s == State{});
    REQUIRE(s.call() == 50 && s.pot() == 150);
    REQUIRE(s.min_to() == 200 && s.max_to() == 10'000);
    for (Action a : {check, raise(199), raise(-1), raise(10'001), Action{Kind::Call, 50},
                     Action{Kind::Fold, 100}, Action{static_cast<Kind>(4)}}) {
        REQUIRE(!s.legal(a));
        rejects([&] { s.act(a); });
        REQUIRE(s == State{});
    }
    rejects([&] { s.payoff(0, hands); });
    rejects([&] { s.reveal(runout); });
    s.act(fold);
    REQUIRE(s.payoff(0, hands) == -50 && s.payoff(1, hands) == 50);
    rejects([&] { s.payoff(2, hands); });
    rejects([&] { s.act(call); });

    s = State::start(1);
    s.act(call);
    REQUIRE(s.street == 0 && s.actor == 0 && s.call() == 0);
    REQUIRE(s.legal(check) && !s.legal(fold) && !s.legal(call));
    REQUIRE(s.legal(raise(200)) && !s.legal(raise(199)));
    s.act(raise(317));
    REQUIRE(s.min_to() == 534 && s.history.back().paid == 217);
    s.act(raise(534));
    REQUIRE(s.min_to() == 751 && s.history.back().paid == 434);
    s.act(call);
    REQUIRE(s.street == 1 && s.actor == 0 && s.last_raise == 100);
    REQUIRE(!s.legal(check)); // no action with a missing public deal
    rejects([&] { s.reveal({3, 3, 4}); });
    rejects([&] { s.reveal(runout); });
    s.reveal({runout[0], runout[1], runout[2]});
    REQUIRE(s.min_to() == 100 && s.max_to() == 9466 && s.pot() == 1068);
    s.act(check);
    s.act(raise(110));
    REQUIRE(s.min_to() == 220 && s.actor == 0);
    s.act(raise(9466));
    REQUIRE(!s.legal(raise(9466)) && !s.legal(check));
    s.act(fold);
    REQUIRE(s.payoff(0, hands) == 644 && s.payoff(1, hands) == -644);
    s.validate();

    for (int initial : {100, 101, 137, 199, 200, 10'000}) {
        s = State::start(0, initial);
        if (initial == 100) REQUIRE(!s.legal(raise(100)));
        else {
            REQUIRE(s.min_to() == std::min(200, initial));
            s.act(raise(initial));
            REQUIRE(!s.legal(raise(initial + 1)));
            REQUIRE(s.legal(call) && s.legal(fold));
        }
        s.act(call);
        REQUIRE(s.terminal && s.board_size() == 5 && s.pot() == 2 * initial);
        rejects([&] { s.payoff(0, hands); });
        s.reveal(runout);
        REQUIRE(s.payoff(0, hands) == initial && s.payoff(1, hands) == -initial);
        auto conflict = hands;
        conflict[1][1] = conflict[0][0];
        rejects([&] { s.payoff(0, conflict); });
        s.validate();
    }
    s = State::start();
    s.act(raise(9999));
    REQUIRE(s.min_to() == 10000);
    s.act(raise(10000));
    REQUIRE(s.call() == 1 && s.last_raise == 9899);
    s.act(call);
    s.reveal({card("Tc"), card("Jc"), card("Qc"), card("Kc"), card("Ac")});
    REQUIRE(s.payoff(0, hands) == 0 && s.payoff(1, hands) == 0);

    s = State::start();
    for (int i = 200; i <= 10'000; i += 100) s.act(raise(i));
    s.act(call);
    REQUIRE(s.terminal && s.history.size() == 100);
    s.reveal(runout);
    s.validate();
    for (int field = 0; field < 6; ++field) {
        auto broken = s;
        switch (field) {
            case 0: ++broken.history[50].paid; break;
            case 1: broken.history[41].seat ^= 1; break;
            case 2: ++broken.history[80].street; break;
            case 3: ++broken.stack[0]; break;
            case 4: broken.terminal = false; break;
            case 5: broken.history.push_back(broken.history.back()); break;
        }
        rejects([&] { broken.validate(); });
    }
    s = State::start();
    s.act(raise(9950));
    s.act(call);
    s.reveal({1, 2, 3});
    REQUIRE(s.min_to() == 50 && !s.legal(raise(49)) && s.legal(raise(50)));
    s.act(check);
    s.act(check);
    rejects([&] { s.reveal({1, 3, 2, 4}); });
    s.reveal({1, 2, 3, 4});
    s.act(raise(50));
    s.act(call);
    REQUIRE(s.terminal && s.board_size() == 5);
    rejects([&] { s.reveal({1, 2, 3, 5, 4}); });
    s.reveal({1, 2, 3, 4, 5});
    s.validate();
}

// Separate accounting model: record lifetime commitments, the last closed
// amount, and how many responses are still needed to end the betting round.
// It never queries the engine to decide which actions or payments are legal.
void check_trajectories() {
    std::mt19937 rng(131);
    int actions = 0;
    for (int n = 0; n < 20'000; ++n) {
        const int btn = n % 2, buy = n % 3 == 0 ? 100 + rng() % 9901 : 10000;
        const auto deal = Deal::from_seed(n);
        State s = State::start(btn, buy);
        std::array<int, 2> committed;
        committed[btn] = 50;
        committed[1 - btn] = 100;
        int closed = 0, highest = 100, increment = 100;
        int pending = 2, street = 0, seat = btn, folder = -1;
        bool done = false;
        while (!done) {
            const int count = street ? 2 + street : 0;
            s.reveal(Board(deal.board.begin(), deal.board.begin() + count));
            s.validate();
            REQUIRE(!s.terminal && s.actor == seat && s.street == street);
            REQUIRE(s.pot() == committed[0] + committed[1]);
            for (int i = 0; i < 2; ++i) {
                REQUIRE(s.stack[i] == buy - committed[i]);
                REQUIRE(s.bet[i] == committed[i] - closed);
            }
            const int cost = highest - committed[seat];
            REQUIRE(s.call() == cost);
            REQUIRE(s.legal(fold) == (cost > 0));
            REQUIRE(s.legal(call) == (cost > 0));
            REQUIRE(s.legal(check) == (cost == 0));
            const int min_to = std::min(highest + increment, buy) - closed;
            const int max_to = buy - closed;
            REQUIRE(s.min_to() == min_to && s.max_to() == max_to);
            for (int to : {min_to - 1, min_to, min_to + 1, max_to - 1, max_to, max_to + 1})
                REQUIRE(s.legal(raise(to)) ==
                        (highest < buy && to >= min_to && to <= max_to));

            const int roll = rng() % 10;
            Action a = cost ? call : check;
            if (roll == 0 && cost) a = fold;
            if (roll >= 6 && highest < buy) {
                const int any = min_to + rng() % (max_to - min_to + 1);
                a = raise(roll == 6 ? max_to : roll == 7 ? min_to : any);
            }

            const int before = committed[seat];
            if (a == fold) {
                folder = seat;
                done = true;
            } else {
                if (a.kind == Kind::Raise) {
                    increment = std::max(increment, closed + a.to - highest);
                    highest = closed + a.to;
                    pending = 1;
                } else --pending;
                committed[seat] = highest;
            }
            s.act(a);
            ++actions;
            REQUIRE(s.history.back() == (Event{seat, street, a, committed[seat] - before}));
            REQUIRE(s.pot() + s.stack[0] + s.stack[1] == 2 * buy);
            seat = 1 - seat;
            if (pending == 0 || (committed[0] == buy && committed[1] == buy)) {
                if (street == 3 || highest == buy) done = true;
                else {
                    ++street;
                    seat = 1 - btn;
                    closed = highest;
                    increment = 100;
                    pending = 2;
                }
            }
        }
        REQUIRE(s.terminal && s.folded == folder);
        REQUIRE(!s.legal(check) && !s.legal(fold) && !s.legal(call) && !s.legal(raise(10000)));
        int expected;
        if (folder >= 0) {
            expected = folder == 0 ? -committed[0] : committed[1];
            REQUIRE(s.street == street);
        } else {
            s.reveal(deal.board);
            const int a = reference7(deal.hands[0], deal.board);
            const int b = reference7(deal.hands[1], deal.board);
            expected = a == b ? 0 : a > b ? highest : -highest;
        }
        REQUIRE(s.payoff(0, deal.hands) == expected);
        REQUIRE(s.payoff(1, deal.hands) == -expected);
        s.validate();
    }
    std::cout << "independent betting and payout checks: 20000 hands, "
              << actions << " actions\n";
}
} // namespace

int main() {
    try {
        check_cards();
        check_betting();
        check_trajectories();
    } catch (const std::exception& e) {
        std::cerr << e.what() << '\n';
        return 1;
    }
}
