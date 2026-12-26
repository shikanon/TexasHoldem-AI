// Export only the arena's deterministic private cards and runout. The verifier
// checks betting, showdown and payouts in the separate upstream engine.
#include "hu/decision.hpp"

#include <charconv>
#include <iostream>
#include <stdexcept>
#include <string_view>

namespace {
std::uint64_t number(std::string_view arg) {
    std::uint64_t value{};
    const auto end = arg.data() + arg.size();
    const auto result = std::from_chars(arg.data(), end, value);
    if (result.ec != std::errc{} || result.ptr != end)
        throw std::invalid_argument("expected unsigned integer");
    return value;
}
}

int main(int argc, char** argv) try {
    if (argc != 4) throw std::invalid_argument("usage: cfr_deals seed offset count");
    const auto seed = number(argv[1]), offset = number(argv[2]), count = number(argv[3]);
    if (!count || count > 100000000 || offset > 2000000000)
        throw std::invalid_argument("bad arena range");
    for (auto i = offset; i < offset + count; ++i) {
        const auto d = hu::Deal::from_seed(hu::derive(hu::derive(seed, i), 0));
        std::cout << i << '\t' << hu::cards(d.hands[0]) << '\t'
                  << hu::cards(d.hands[1]) << '\t' << hu::cards(d.board) << '\n';
    }
    return std::cout ? 0 : 1;
} catch (const std::exception& ex) {
    std::cerr << ex.what() << '\n';
    return 1;
}
