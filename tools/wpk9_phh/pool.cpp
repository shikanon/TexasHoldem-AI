// Convert anonymized public betting sequences to the leaf counts consumed by
// wpk9_imitation/frequencies.mjs. Reject the whole sequence on any mismatch.
#include "multi/betting.hpp"

#include <array>
#include <iostream>
#include <map>
#include <sstream>
#include <string>
#include <vector>

namespace {
using namespace multi;
using Key = std::array<int, 5>;
using Counts = std::array<std::int64_t, 7>;
struct Sample { Key key; int action, size; };
struct Pool {
    std::map<Key, Counts> rows;
    std::map<std::string, int> rejected;
    std::array<std::array<int, 3>, 9> positions{};
    int hands = 0;
    void record(std::istream& input) {
        Start start{{}, Seats(511), 8, 0, 0, 0};
        if (!(input >> start.small >> start.big)) throw std::invalid_argument("stakes");
        for (int& x : start.stack)
            if (!(input >> x)) throw std::invalid_argument("stacks");
        Betting b(start);
        int street = 0;
        std::vector<Sample> samples;
        std::array<bool,9> voluntary{}, raised{};
        for (;;) {
            int actor, amount;
            if ((input >> std::ws).eof()) break;
            if (!(input >> actor >> amount) || samples.size() > 2048)
                throw std::invalid_argument("notation");
            if (actor == -1 && amount == 0) {
                ++street;
                if (street > 3 || (b.done() ? b.live.count() < 2 : street != b.street))
                    throw std::invalid_argument("board");
                continue;
            }
            if (actor != b.actor || actor < 0 || actor >= 9 || amount < -1 || street != b.street)
                throw std::invalid_argument("turn");
            const std::int64_t c = b.call(), p = b.pot;
            const int live = static_cast<int>(b.live.count());
            const int price = !c ? 0 : 8*c <= p ? 1 : 3*c <= p ? 2 : 3;
            const int position = (actor+1)%9;
            Key key{2*int(c != 0) + int(b.can_raise()), street, price,
                    live <= 2 ? 0 : live <= 4 ? 1 : 2, position};
            using hu::Kind;
            const auto kind = amount == -1 ? Kind::Fold : amount ? Kind::Raise :
                              c ? Kind::Call : Kind::Check;
            // A legal raise requires enough chips to cover the uncapped call.
            const auto delta = amount - c - b.bet[actor];
            const int bucket = 3*delta <= p+c ? 0 : 3*delta <= 2*(p+c) ? 1 : delta <= p+c ? 2 : 3;
            b.act(actor, {kind, std::max(0,amount)});
            if (!street) {
                if (kind == Kind::Raise || kind == Kind::Call) voluntary[position] = true;
                if (kind == Kind::Raise) raised[position] = true;
            }
            samples.push_back({key, (amount > 0) + (amount >= 0), bucket});
        }
        if (!b.done() || samples.empty() || (b.live.count() > 1 && street != 3))
            throw std::invalid_argument("incomplete");
        ++hands;
        for (int i=0; i<9; ++i) {
            ++positions[i][0];
            positions[i][1] += voluntary[i];
            positions[i][2] += raised[i];
        }
        for (const auto& s : samples) {
            auto& row = rows[s.key];
            ++row[s.action];
            if (s.action == 2) ++row[s.size + 3];
        }
    }
};
}
int main() {
    std::ios::sync_with_stdio(false);
    std::cin.tie(nullptr);
    std::map<std::string, Pool> pools;
    std::string line;
    while (std::getline(std::cin,line)) {
        std::istringstream s(line);
        std::string cohort;
        if (!(s >> cohort) || cohort.empty() || cohort.size() > 32 ||
            cohort.find_first_not_of("abcdefghijklmnopqrstuvwxyz0123456789_") != std::string::npos)
            return 2;
        auto& p = pools[cohort];
        try { p.record(s); }
        catch (const std::invalid_argument& err) { ++p.rejected[err.what()]; }
    }
    if (!std::cin.eof()) return 3;
    for (const auto& [key, p] : pools) {
        std::cout << key << " hands " << p.hands << '\n';
        for (const auto& [reason, n] : p.rejected)
            std::cout << key << " rejected " << n << ' ' << reason << '\n';
        for (int j=0; j<9; ++j) {
            std::cout << key << " pos " << j;
            for (auto x : p.positions[j]) std::cout << ' ' << x;
            std::cout << '\n';
        }
        for (const auto& [k, counts] : p.rows) {
            std::cout << key << " count " << k[0];
            for (int j=1; j<5; ++j) std::cout << '/' << k[j];
            for (auto n : counts) std::cout << ' ' << n;
            std::cout << '\n';
        }
    }
}
