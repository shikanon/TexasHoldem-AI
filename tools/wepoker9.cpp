// Strict public-state replay. Terminal evidence is only accepted by "settle".
#include "multi/search.hpp"
#include "multi/refinement.hpp"

#include <cstdlib>
#include <iostream>
#include <limits>
#include <optional>
#include <set>

namespace {
using namespace multi;
using hu::Json;

void require(bool ok, const char* what) {
    if (!ok) throw std::invalid_argument(what);
}

int integer(const Json& x) {
    require(x.is_number_integer() && x >= 0 && x <= std::numeric_limits<int>::max(),
            "expected nonnegative int32");
    return x.get<int>();
}

Json seats(Seats mask) {
    auto result = Json::array();
    for (int i = 0; i < max_seats; ++i) if (mask.test(i)) result.push_back(i);
    return result;
}

Fees fee_config(const Json& q) {
    const auto& m = q.at("mode");
    const auto& r = q.at("rounding");
    const auto& a = q.at("allocation");
    require(m == "fixed100" || m == "flop_only" || m == "every_hand", "unknown fee mode");
    require(r == "floor" || r == "nearest" || r == "ceil", "unknown rounding");
    require(a == "main_first" || a == "proportional", "unknown allocation");
    return {m == "fixed100" ? FeeMode::Fixed100 : m == "flop_only" ? FeeMode::FlopOnly : FeeMode::EveryHand,
            r == "floor" ? Rounding::Floor : r == "nearest" ? Rounding::Nearest : Rounding::Ceil,
            a == "main_first" ? Allocation::MainFirst : Allocation::Proportional};
}

struct Cards {
    std::bitset<52> used;
    hu::Board read(const Json& s, std::size_t n) {
        const auto cards = hu::parse_cards(s.get<std::string>());
        require(cards.size() == n, "wrong card count for street");
        for (auto c : cards) {
            require(!used.test(c), "duplicate card");
            used.set(c);
        }
        return cards;
    }
    hu::Hand hole(const Json& s) {
        auto cards = read(s, 2);
        return {cards[0], cards[1]};
    }
};

// Load exactly once per worker. Paths and flags are never part of player input.
struct Options {
    std::optional<fine::Model> model;
    ContinuationStyle style=ContinuationStyle::Normal;
    bool selective=false, audit=false;
    Options() {
        if (const char* name=std::getenv("WPK9_CONTINUATION")) {
            auto it=std::find(style_names.begin(),style_names.end(),std::string_view(name));
            require(it!=style_names.end(),"invalid WPK9_CONTINUATION");
            style=ContinuationStyle(it-style_names.begin());
            audit=true;
        }
        if (const char* name=std::getenv("WPK9_SEARCH_SCOPE")) {
            const std::string_view scope(name);
            require(scope=="all" || scope=="selective","invalid WPK9_SEARCH_SCOPE");
            selective=scope=="selective";
            audit=true;
        }
        if (const char* file=std::getenv("WPK9_PREFLOP_FILE")) model=fine::Model::load(file);
    }
};

Json dispatch(const Json& q,const Options& options) {
    const auto started = hu::now_ms();
    const auto op = q.at("op").get<std::string>();
    const bool close = op == "settle", decide = op == "decide";
    require(close || decide || op == "solve", "unknown operation");
    // All operation-specific fields are mandatory, including empty board/show.
    require(q.size() == 11 + (close ? 1 : decide ? 5 : 3) + q.count("request_id")
            + (close ? 0 : q.count("continuation")), "unexpected fields");
    const Fees fees = fee_config(q);
    const auto& profile = q.at("profile");
    require(profile == "wpk9-each-1sb" || profile == "wpk9-each-1bb", "unknown profile");
    const auto& stack = q.at("stack");
    const int sb = integer(q.at("sb")), bb = integer(q.at("bb"));
    require(stack.is_array() && stack.size() == max_seats, "expected nine starting balances");
    Start start{{}, {}, integer(q.at("button")), sb, bb, profile == "wpk9-each-1sb" ? sb : bb};
    start.dealt.set();
    for (int i = 0; i < max_seats; ++i) start.stack[i] = integer(stack[i]);
    Betting state(start);
    const auto& actions = q.at("actions");
    require(actions.is_array() && actions.size() <= 2048, "invalid public actions");
    std::vector<PublicAction> events;
    for (const auto& e : actions) {
        require(!state.done() && e.is_array() && e.size() == 2, "invalid event");
        const int i = integer(e.at(0));
        require(i == state.actor, "action out of turn");
        auto a = hu::parse_action(e.at(1).get<std::string>());
        events.push_back({i,state.street,state.pot,state.call(),state.bet[i],
                          *std::max_element(state.bet.begin(),state.bet.end()),state.can_raise(),a,int(state.live.count())});
        state.act(i,a);
    }
    require(close == state.done(), close ? "betting not closed" : "betting already closed");
    Cards cards;
    const bool showdown = close && state.live.count() > 1;
    const auto board = cards.read(q.at("board"), showdown ? 5 : state.street ? state.street+2 : 0);
    if (!close) {
        hu::Hand hand{};
        if (decide) {
            require(integer(q.at("seat")) == state.actor, "wrong decision seat");
            hand = cards.hole(q.at("hole"));
        }
        const int budget = integer(q.at("budget_ms"));
        const int n = integer(q.at("iterations"));
        require(budget >= 1 && budget <= 2400 && n >= 1 && n <= 1000000, "search limits");
        const auto leaf=q.value("continuation","checkdown");
        const bool fast=leaf=="blueprint" || leaf=="prior", research=leaf=="research";
        require(leaf=="rollout" || leaf=="checkdown" || leaf=="multiway" || research ||
                (fast && decide),"unknown continuation");
        const bool compatible=sb==3 && bb==6 && fees.rounding==Rounding::Floor &&
                              fees.allocation==Allocation::Proportional;
        require(leaf!="blueprint" || compatible,"unsupported blueprint rules");
        const int panel=compatible && leaf!="prior" ? bp::room(start.ante_each,fees) : -1;
        Search cfg{unsigned(integer(q.at("seed"))), unsigned(n), started+budget, !decide,leaf!="checkdown",
                   leaf=="multiway" || research,research,panel,fast};
        if (options.model && compatible && (research || leaf=="blueprint")) cfg.model=&*options.model;
        if (research) {
            cfg.style=options.style;
            cfg.selective=options.selective;
            cfg.audit=options.audit;
        }
        auto result = search(state,fees,events,board,hand,cfg);
        result["actor"] = state.actor;
        result["call"] = state.call();
        result["pot"] = state.pot;
        if (state.can_raise()) result["raise_to"] = {state.min_to(),state.max_to()};
        return result;
    }
    const auto& show = q.at("show");
    require(show.is_array() && show.size() == max_seats, "expected nine showdown slots");
    Chips scores{};
    for (int i = 0; i < max_seats; ++i) {
        if (showdown && state.live[i]) scores[i] = hu::rank7(cards.hole(show[i]),board);
        else require(show[i].is_null(), "do not send unrevealed hands");
    }
    const auto result = settle(state,start.button,bb,fees,scores);
    Json pots = Json::array(), timeline = Json::array();
    for (const auto& p : result.pots) {
        pots.push_back({{"gross",p.gross},{"fee",p.fee},{"eligible",seats(p.eligible)},
                        {"winners",seats(p.winners)},{"awards",p.awards}});
    }
    for (const auto& e : events) {
        timeline.push_back({{"seat",e.seat},{"street",e.street},{"action",hu::token(e.action)},
                            {"pot",e.pot},{"call",e.call},{"bet",e.bet},{"to_call",e.to_call},
                            {"can_raise",e.can_raise}});
    }
    return {{"fee",result.fee},{"pot",state.pot},{"paid",state.paid},{"returned",state.returned},
            {"street",state.street},{"live",seats(state.live)},{"saw_flop",showdown || state.street>0},
            {"won",result.won},{"net",result.net},{"next_stack",result.next_stack},
            {"pots",std::move(pots)},{"actions",std::move(timeline)}};
}
} // namespace

int main() try {
    const Options options;
    for (std::string line; std::getline(std::cin,line); ) {
        try {
            require(line.size() <= 262144, "request too large");
            std::set<std::string> keys;
            auto input = Json::parse(line, [&](int depth, Json::parse_event_t event, Json& v) {
                require(depth <= 4, "nested input");
                if (event == Json::parse_event_t::key)
                    require(depth == 1 && keys.insert(v.get<std::string>()).second, "duplicate or nested key");
                return true;
            });
            const int id = input.contains("request_id") ? integer(input.at("request_id")) : -1;
            auto response = dispatch(input,options);
            if (id >= 0) response["request_id"] = id;
            std::cout << response.dump() << std::endl;
        } catch (const Json::exception&) {
            std::cout << Json{{"error","invalid JSON, field or type"}}.dump() << std::endl;
        } catch (const std::exception& e) {
            std::cout << Json{{"error",e.what()}}.dump() << std::endl;
        }
    }
    return 0;
} catch (const std::exception& e) {
    std::cerr<<"wpk9 worker configuration: "<<e.what()<<"\n";
    return 1;
}
