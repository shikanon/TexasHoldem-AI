#pragma once
#include "hu/policy.hpp"
#include <memory>
#include <random>
#include <nlohmann/json.hpp>

namespace hu {
using Json = nlohmann::json;
using Rng = std::mt19937_64;
double now_ms();
Board parse_cards(const std::string&);
std::string cards(const auto& list) {
    std::string str;
    for (auto c : list) str += name(c);
    return str;
}
Action parse_action(std::string_view);
std::string token(Action);
Json encode(const State&);
State decode(const Json&);
Json encode(const Dist&);
Dist distribution(const Json&, const State&);
void check_policy(const State&, const Dist&);
void advance(State&, Action, const Board&); // Reveal only up to current street.
Action sample(const Dist&, Rng&);
std::uint64_t derive(std::uint64_t seed, std::uint64_t stream);

struct Config {
    std::string executable, model;
    std::string mode = "base"; // base, shadow, river, hybrid
    int limit_ms = 2850;
    bool wide = false;
    int threads = 2;
    std::string opponent_model;
};
struct Decision {
    Action action;
    Dist policy;
    Json stats;
    Json json() const;
};

// One instance per decision stream. The controller and both processes
// share no dealer state. Call new_hand() before the first decision of a deal.
class Controller {
    struct Impl;
    std::unique_ptr<Impl> impl;
public:
    explicit Controller(const Config&);
    ~Controller();
    void new_hand();
    Decision choose(const State&, Hand, Rng&);
    void warmup();
    long footprint_mb() const;
};

// The table owns an independent watchdog, outside the policy controller.
// The coordinator sees a single player's view and a private action seed.
class TablePlayer {
    struct Impl;
    std::unique_ptr<Impl> impl;
public:
    explicit TablePlayer(const Config&);
    ~TablePlayer();
    void new_hand(std::string mode);
    Decision choose(const State&,Hand,Rng&);
};
int coordinator(const Config&);
int worker(const Config&, bool search);
std::string file_hash(const std::string&);
int arena(const Config&, const Json& args);
}
