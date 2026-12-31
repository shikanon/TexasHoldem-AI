// Read the numeric stream from wpk9_recall/extra.py. Never receive cards,
// player identifiers, or outcomes. Each row is one complete, ante-free hand.
#include "multi/betting.hpp"
#include <algorithm>
#include <array>
#include <cctype>
#include <iostream>
#include <sstream>
#include <stdexcept>

namespace {
using hu::Kind;
void require(bool ok) {
    if (!ok) throw std::invalid_argument("invalid public hand");
}

int number(std::istream& in) {
    int n;
    require(bool(in >> n));
    require(in.eof() || std::isspace(in.peek()));
    return n;
}

void replay(std::istream& in) {
    const int group = number(in), mask = number(in), sb = number(in);
    require(group >= 0 && mask >= 0 && mask <= 511 && sb >= 0 && sb < 9);
    // PHH uses small-blind-relative seats. Rotate only the emitted symbols.
    multi::Start start{{}, multi::Seats(511), 8, number(in), number(in), 0};
    for (auto& stack : start.stack) stack = number(in);
    multi::Betting b(start);
    std::array<int, 9> symbols;
    symbols.fill(-1);
    std::array<int, 3> live{};
    int n = 0, street = 0, limps = 0;
    bool open = false;
    while (!(in >> std::ws).eof()) {
        const int i = number(in), to = number(in);
        if (i == -1 && to == 0) {
            ++street;
            // All-in runouts still reach the next street, without a new actor.
            require(street <= 3 && (b.done() ? b.live.count() >= 2 : b.street == street));
            live[street-1] = int(b.live.count());
            continue;
        }
        require(++n <= 2048 && !b.done() && i == b.actor && b.street == street && to >= -1);
        const int call = b.call();
        const auto kind = to < 0 ? Kind::Fold : to ? Kind::Raise : call ? Kind::Call : Kind::Check;
        // Match wpk9_recalibrated/filter.mjs encode(), using pre-action prices.
        int& symbol = symbols[(sb+i)%9];
        if (!street) {
            if (symbol < 0) {
                if (kind == Kind::Raise)
                    symbol = open ? 10 : (double(to)/start.big - limps > 3.5 ? 7 : 4);
                else symbol = kind == Kind::Call ? 1 : 0;
            }
            if (kind == Kind::Raise) open = true;
            else if (kind == Kind::Call) ++limps;
        } else if (kind == Kind::Raise && symbol > 0 && (symbol-1)%3 == 0) {
            const double fraction = double(to-b.bet[i]-call)/(b.pot+call);
            symbol += fraction >= .97 ? 2 : 1;
        }
        b.act(i, {kind, std::max(0, to)});
    }
    require(n && b.done() && (street == 3 || b.live.count() < 2));
    std::cout << group << ' ' << mask << ' ' << sb;
    for (int count : live) std::cout << ' ' << count;
    for (int symbol : symbols) std::cout << ' ' << symbol;
    std::cout << '\n';
}
} // namespace

int main() {
    std::ios::sync_with_stdio(false);
    for (std::string line; std::getline(std::cin, line);) {
        try {
            require(line.size() < 131072);
            std::istringstream in(line);
            replay(in);
        } catch (const std::exception&) {
            std::cout << "BAD\n";
        }
    }
}
