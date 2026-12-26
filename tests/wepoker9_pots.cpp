// Offline test oracle for synthetic, completed Trainer hands only.
#include "hu/game.hpp"
#include "multi/betting.hpp"
#include <nlohmann/json.hpp>

#include <iostream>
#include <limits>

namespace {
using Json = nlohmann::json;

void require(bool ok) {
    if (!ok) throw std::runtime_error("pot invariant failed");
}

void unit_tests() {
    using multi::Contribution;
    const int max = std::numeric_limits<int>::max();
    const Contribution large[]{{max, false}, {max, false}, {max, true}};
    const auto pot = multi::pots(large);
    require(pot.size() == 1 && pot[0].chips == 3LL * max && pot[0].eligible.to_ulong() == 3);
    for (const auto& invalid : std::vector<std::vector<Contribution>>{
            {}, {{1, false}}, {{-1, true}, {2, false}, {2, false}},
            {{2, false}, {3, false}}, {{0, false}, {0, false}},
            {{1, false}, {2, true}, {2, true}}, std::vector<Contribution>(10, {1, false})}) {
        try { multi::pots(invalid); }
        catch (const std::invalid_argument&) { continue; }
        throw std::runtime_error("invalid pot accepted");
    }
    // A seat left out of a deal keeps its balance. This exercises the
    // rules library only, without selecting a short-handed policy.
    multi::Start sparse{{}, {}, 7, 1, 2, 1};
    sparse.stack.fill(80);
    for (int i : {0, 3, 6, 7}) sparse.dealt.set(i);
    multi::Betting g(sparse);
    require(g.actor == 6 && g.pot == 7 && g.bet[0] == 1 && g.bet[3] == 2);
    require(g.stack[8] == 80 && g.paid[8] == 0 && !g.live[8]);
    for (int i : {6, 7, 0}) g.act(i, {hu::Kind::Fold});
    require(g.done() && g.pot == 6 && g.returned[3] == 1);
    require(g.matched_pots().at(0).eligible.to_ulong() == (1u << 3));

    // An exact ante all-in remains eligible, but is never asked to act.
    sparse.stack[6] = 1;
    multi::Betting short_stack(sparse);
    require(short_stack.actor == 7 && short_stack.live[6] && !short_stack.stack[6]);
    for (int i : {7, 0}) short_stack.act(i, {hu::Kind::Fold});
    auto layers = short_stack.matched_pots();
    require(layers.size() == 2 && layers[0].chips == 4 && layers[0].eligible[6]);
    require(layers[1].chips == 2 && !layers[1].eligible[6] && layers[1].eligible[3]);
}

// Trainer cash test convention: seat 0 is SB, last seat BTN, one unit
// is half a BB. Neither the unit nor the odd-chip rule is a room default.
Json evaluate(const Json& record) {
    const auto& seats = record.at("seats");
    require(seats.size() == 9);
    std::vector<multi::Contribution> contributions;
    std::bitset<52> used;
    const auto parse = [&](const Json& text) {
        const int c = hu::card(text.get<std::string>());
        require(!used.test(c));
        used.set(c);
        return c;
    };
    hu::Board board;
    for (const auto& c : record.at("board")) board.push_back(parse(c));
    std::array<int, 9> scores{};
    int live = 0;
    for (std::size_t i = 0; i < seats.size(); ++i) {
        const auto& s = seats[i];
        contributions.push_back({s.at("paid").get<int>(), s.at("folded").get<bool>()});
        if (!contributions.back().folded) ++live;
        if (s.contains("show")) {
            require(!contributions.back().folded && s.at("show").size() == 2);
            const auto& h = s.at("show");
            scores[i] = hu::rank7({parse(h.at(0)), parse(h.at(1))}, board);
        }
    }
    for (int i = 0; i < 9; ++i)
        require(seats[i].contains("show") == (live > 1 && !contributions[i].folded));

    Json amounts = Json::array();
    std::array<std::int64_t, 9> won{};
    for (auto& pot : multi::pots(contributions)) {
        amounts.push_back(pot.chips);
        int best = -1;
        for (int i = 0; i < 9; ++i)
            if (pot.eligible[i]) best = std::max(best, scores[i]);
        for (int i = 0; i < 9; ++i)
            if (scores[i] != best) pot.eligible.reset(i);
        const auto count = static_cast<int>(pot.eligible.count());
        auto extra = pot.chips % count;
        for (int i = 0; i < 9; ++i)
            if (pot.eligible[i]) won[i] += pot.chips / count + (extra-- > 0);
    }
    return {{"pots", amounts}, {"won", won}};
}
} // namespace

int main() {
    unit_tests();
    for (std::string line; std::getline(std::cin, line); )
        std::cout << evaluate(Json::parse(line)).dump() << '\n';
}
