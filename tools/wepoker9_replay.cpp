// Public betting audit, separate from every policy entry point.
#include "hu/decision.hpp"
#include "multi/betting.hpp"

#include <iostream>
#include <limits>
#include <set>

namespace {
using hu::Json;
using namespace multi;

void require(bool ok, const char* why) {
    if (!ok) throw std::invalid_argument(why);
}

int integer(const Json& value) {
    require(value.is_number_integer() && value >= 0 && value <= std::numeric_limits<int>::max(),
            "expected nonnegative integer chips or seat");
    return value.get<int>();
}

Json indexes(Seats seats) {
    Json ids = Json::array();
    for (int i = 0; i < max_seats; ++i) if (seats[i]) ids.push_back(i);
    return ids;
}

// Read back the dealer's net payouts in main-pot then side-pot order.
// This verifies eligibility and conservation, not hand strength or tie breaks.
Chips carry(const Betting& state, const std::vector<Pot>& pots, const Json& awards,
            std::int64_t rake100, bool flop) {
    require(awards.is_array() && awards.size() == pots.size(), "need one payout array per pot");
    Chips next = state.stack;
    std::int64_t fee = state.pot;
    for (std::size_t p = 0; p < pots.size(); ++p) {
        const auto& row = awards[p];
        require(row.is_array() && row.size() == max_seats, "expected nine net payouts");
        std::int64_t left = pots[p].chips;
        for (int i = 0; i < max_seats; ++i) {
            const int amount = integer(row[i]);
            require(amount <= left && (!amount || pots[p].eligible[i]), "invalid payout");
            next[i] += amount;
            left -= amount;
            fee -= amount;
        }
    }
    // Until the room's rounding and trigger are known, accept either adjacent
    // whole chip, and allow a zero fee if the hand ended before the flop.
    require((!flop && !fee) || fee == rake100 / 100 || fee == (rake100 + 99) / 100,
            "payouts inconsistent with whole-hand rake");
    return next;
}

Json replay(const Json& q) {
    require(q.is_object() && q.size() == 6 + q.count("awards"), "unexpected fields");
    const auto& profile = q.at("profile");
    require(profile == "wpk9-each-1sb" || profile == "wpk9-each-1bb", "unknown research profile");
    const int sb = integer(q.at("sb")), bb = integer(q.at("bb"));
    const auto& stack = q.at("stack");
    require(stack.is_array() && stack.size() == max_seats, "expected nine starting balances");
    Start start{{}, {}, integer(q.at("button")), sb, bb, profile == "wpk9-each-1sb" ? sb : bb};
    start.dealt.set();
    for (int i = 0; i < max_seats; ++i) start.stack[i] = integer(stack[i]);
    Betting state(start);
    const auto& events = q.at("actions");
    require(events.is_array(), "actions must be an array");
    for (const auto& event : events) {
        require(event.is_array() && event.size() == 2 && event[1].is_string(), "expected [seat, action]");
        state.act(integer(event[0]), hu::parse_action(event[1].get<std::string>()));
    }
    Json out{{"profile", profile}, {"dealt", indexes(state.dealt)}, {"live", indexes(state.live)},
             {"actor", state.actor}, {"street", state.street}, {"pot", state.pot},
             {"stack", state.stack}, {"bet", state.bet}, {"paid", state.paid},
             {"returned", state.returned}, {"closed", state.done()}};
    if (!state.done()) {
        require(!q.contains("awards"), "betting still open");
        out["call"] = state.call();
        if (state.can_raise()) out["raise_to"] = {state.min_to(), state.max_to()};
        return out;
    }
    const auto pots = state.matched_pots();
    auto& layers = out["pots"] = Json::array();
    for (const auto& p : pots) layers.push_back({{"chips", p.chips}, {"eligible", indexes(p.eligible)}});
    // Exact hundredths of one chip, before rounding. Cap ONCE across pots.
    const auto rake100 = std::min(3LL * state.pot, 300LL * bb);
    const bool flop = state.street > 0 || state.live.count() > 1;
    out["rake_hundredths"] = {{"every_hand", rake100}, {"flop_only", flop ? rake100 : 0}};
    if (q.contains("awards")) out["next_stack"] = carry(state, pots, q.at("awards"), rake100, flop);
    return out;
}
} // namespace

int main() {
    for (std::string line; std::getline(std::cin, line); ) {
        try {
            // The schema has only a single root object. Never let a repeat
            // of "stack", "actions" or "profile" silently replace the first.
            std::set<std::string> keys;
            const auto result = replay(Json::parse(line, [&](int depth, Json::parse_event_t event, Json& v) {
                if (event == Json::parse_event_t::key)
                    require(depth == 1 && keys.insert(v.get<std::string>()).second, "duplicate or nested key");
                return true;
            }));
            std::cout << result.dump() << std::endl;
        } catch (const std::exception& e) {
            std::cout << Json{{"error", e.what()}}.dump() << std::endl;
        }
    }
}
