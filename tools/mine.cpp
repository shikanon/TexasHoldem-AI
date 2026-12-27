// build/mine FILE.jsonl ... > review.jsonl
// Input: development arena logs. Output: up to 50 deduplicated public
// decision requests. Only the nested "request" belongs in hu batch.
// Scores rank review targets, not EV or exploitability. Loss contributes
// one point per BB. A different sampled action on an identical prefix
// adds 200. Public strata occurring below 1% add up to 60 points.
// Verify with python3 tests/mine_test.py after building hu and mine.
#include "hu/cfr.hpp"

#include <algorithm>
#include <charconv>
#include <cmath>
#include <fstream>
#include <iostream>
#include <map>
#include <set>
#include <stdexcept>
#include <string>
#include <tuple>

namespace {
using namespace hu;

void require(bool ok, const char* why) {
    if (!ok) throw std::runtime_error(why);
}

int integer(const Json& j, int lo, int hi) {
    require(j.is_number_integer() && j >= lo && j <= hi, "invalid integer");
    return j.get<int>();
}

double number(const Json& j) {
    require(j.is_number() && std::isfinite(j.get<double>()), "invalid numeric field");
    return j.get<double>();
}

Json read(std::ifstream& file) {
    std::string line;
    require(bool(std::getline(file, line)), "incomplete log");
    // Reject repeated keys instead of silently accepting the last label.
    std::vector<std::set<std::string>> fields;
    const auto callback = [&](int, Json::parse_event_t event, Json& value) {
        using E = Json::parse_event_t;
        if (event == E::object_start) fields.emplace_back();
        if (event == E::key) require(fields.back().insert(value.get<std::string>()).second, "duplicate key");
        if (event == E::object_end) fields.pop_back();
        return true;
    };
    auto row = Json::parse(line, callback);
    require(row.is_object(), "object expected");
    return row;
}

void check_fields(const Json& row, const std::set<std::string>& names) {
    require(row.is_object(), "object expected");
    for (const auto& [name, unused] : row.items())
        require(names.contains(name), "unknown or non-development field");
}

// Closed registry: never infer eligibility from a filename. No H1/H2,
// reserved opponents, arbitrary model artifacts or unrecognized schemas.
const std::set<std::string> training = {
    "river", "tag", "lag", "nit", "station", "maniac", "delay", "min", "overbet",
    "nearjam", "odd", "limpraise", "long", "lbr", "lbr-wide", "cfr", "cfr-menu"
};
const std::set<std::string> modes = {"base", "river", "shadow", "hybrid", "defense", "plan", "robust", "multi"};

std::uint64_t validate_header(const Json& h) {
    check_fields(h, {"deals","offset","opponent","rules","mode","old","model","old_model",
                     "limit_ms","threads","wide","seed","model_sha256","opponent_sha256","old_sha256",
                     "opponent_release","menu_projection"});
    const bool menu=h.at("opponent")=="cfr-menu";
    require(menu==h.contains("menu_projection"),"unexpected projection");
    if (menu)
        require(h.at("menu_projection")=="cfr-v2-linear-v1" && h.contains("opponent_release") &&
                h.at("mode")=="base" && (h.at("old")=="" || h.at("old")=="base"),"invalid menu run");
    if (h.contains("opponent_release")) {
        require((menu || h.at("opponent")=="cfr") && h.at("opponent_release")=="v0.5.3" &&
                h.at("opponent_sha256")=="c3a8edc4cc78098f07ac3e4ecbbb3dacae298a266b9fcd5fc788d0e2b6fcfc8e",
                "unknown CFR policy");
    }
    require(training.contains(h.at("opponent").get<std::string>()), "ineligible opponent");
    require(h.at("rules") == "HU100-50-100-0-0-v1", "unknown rules");
    require(modes.contains(h.at("mode").get<std::string>()) &&
            (h.at("old") == "" || modes.contains(h.at("old").get<std::string>())), "unknown mode");
    require(h.at("wide").is_boolean(), "invalid wide flag");
    integer(h.at("limit_ms"), 50, 2850);
    if (h.contains("threads")) integer(h.at("threads"), 1, 8);
    for (std::string key : {"model", "old_model"}) {
        if (!h.contains(key)) continue;
        const auto model = h.at(key).get<std::string>();
        require((key == "old_model" && model == "same") || model == "river.onnx" ||
                model == "river-compact.onnx" || model == ".local/models/river.onnx" ||
                model == ".local/models/river-compact.onnx", "unregistered development model");
    }
    const auto digits = h.at("seed").get<std::string>();
    std::uint64_t seed = 0;
    auto [end, err] = std::from_chars(digits.data(), digits.data() + digits.size(), seed);
    require(err == std::errc{} && end == digits.data() + digits.size() &&
            digits == std::to_string(seed), "expected decimal uint64 seed");
    return seed;
}

struct Selection {
    int points;
    std::string reason, opponent;
    int index, seat, net;
    std::uint64_t deal;
};

// A request determines its stratum. Within a stratum the rarity bonus is
// constant, so keeping its best 50 unique queries is sufficient globally.
struct Top {
    std::map<std::string, Selection> kept;
    int threshold = -1;

    void add(std::string request, const Selection& item) {
        // An independent deal can appear across seats, adjacent streets
        // and opposing scripts. Keep only its highest-scored decision.
        auto same = kept.find(request);
        if (same != kept.end() && same->second.points >= item.points) return;
        for (auto it = kept.begin(); it != kept.end(); ++it) {
            if (it->second.deal != item.deal) continue;
            if (it->second.points >= item.points) return;
            kept.erase(it);
            break;
        }
        auto [it, inserted] = kept.try_emplace(std::move(request), item);
        if (!inserted && item.points > it->second.points) it->second = item;
        if (kept.size() > 50) {
            auto worst = std::min_element(kept.begin(), kept.end(), [](const auto& a, const auto& b) {
                return a.second.points < b.second.points;
            });
            threshold = worst->second.points;
            kept.erase(worst);
        }
    }
};

struct Library {
    struct Stratum { std::uint64_t visits = 0; Top top; };
    std::map<std::tuple<int,int,int,int>, Stratum> groups;
    std::uint64_t total = 0;
    std::uint64_t current_deal = 0;

    void consider(const State& s, Hand own, const std::string& opponent,
                  int index, int net, bool diverged) {
        // Public-only bins: street, position, facing size, history length.
        const int size = s.call() == 0 ? 0 : s.call() == s.stack[s.actor] ? 4 :
                         s.call() * 2 >= s.pot() ? 3 : s.call() * 3 >= s.pot() ? 2 : 1;
        const int depth = s.history.size() >= 32 ? 2 : s.history.size() >= 10 ? 1 : 0;
        auto& bin = groups[{s.street, s.actor, size, depth}];
        ++bin.visits;
        ++total;
        const int points = std::max(0, -net) + (diverged ? 20000 : 0);
        if (points <= bin.top.threshold) return;
        auto query = encode(s);
        std::sort(own.begin(), own.end());
        query["hand"] = cards(own);
        std::string reason = net <= -2000 ? "high_loss" : net < 0 ? "loss" : "";
        if (diverged) reason += reason.empty() ? "version_divergence" : "+version_divergence";
        bin.top.add(query.dump(), {points, reason, opponent, index, s.actor, net, current_deal});
    }

    void print() const {
        Top best;
        for (const auto& [key, bin] : groups) {
            const double rarity = double(total) / (100. * bin.visits);
            const int bonus = std::clamp<int>(std::lround(1500 * std::log2(rarity)), 0, 6000);
            for (const auto& [request, item] : bin.top.kept) {
                auto ranked = item;
                if (bonus) {
                    ranked.points += bonus;
                    ranked.reason += ranked.reason.empty() ? "rare_stratum" : "+rare_stratum";
                }
                if (ranked.points > 0) best.add(request, ranked);
            }
        }
        std::vector<std::pair<std::string, Selection>> output(best.kept.begin(), best.kept.end());
        std::stable_sort(output.begin(), output.end(), [](const auto& a, const auto& b) {
            return a.second.points > b.second.points;
        });
        for (const auto& [request, item] : output) {
            const Json row = {{"priority", item.points / 100.}, {"reason", item.reason},
                              {"opponent", item.opponent}, {"index", item.index}, {"seat", item.seat},
                              {"net", item.net}, {"request", Json::parse(request)}};
            std::cout << row.dump() << '\n';
        }
    }
};

struct Stats {
    bool inspect_cfr = false;
    Json cfr_counts = Json::object();
    std::int64_t net = 0, decisions = 0, scheduled = 0, adopted = 0, emergencies = 0;
    std::int64_t opponent_actions = 0;
    std::int64_t late = 0, overtime = 0, in_time_ok = 0;
    double peak = 0;
    Json statuses = Json::object();

    void record(const Json& trace, const State& state, const std::string& mode) {
        require(trace.is_array() && trace.size() == 5 &&
                integer(trace.at(0), 0, 256) == int(state.history.size()), "invalid decision index");
        const auto source = trace.at(1).get<std::string>();
        const auto status = trace.at(2).get<std::string>();
        const double ms = number(trace.at(3)), p = number(trace.at(4));
        require(ms >= 0 && p > 0 && p <= 1.000001, "invalid decision measurement");
        require(source == "experimental_dcfr" || source == "river_v3" || source == "emergency",
                "unknown decision source");
        const bool planned = mode == "defense"
            ? (state.street == 3 && state.call() > 0 && state.stack[1-state.actor] == 0)
            : mode != "base" &&
            (state.street == 3 || (state.street == 2 && mode != "river" && mode != "plan" && mode != "robust" && mode != "multi"));
        if (planned) {
            ++scheduled;
            statuses[status] = statuses.value(status, 0) + 1;
            if (status == "ok" && ms < 3000) ++in_time_ok;
        }
        const bool approx=status=="ok_multi_approx";
        if (approx) require(mode=="multi" && source=="experimental_dcfr","bad approximate adoption");
        if (source == "experimental_dcfr") {
            require(planned && mode != "shadow" && (status == "ok" || approx), "invalid search adoption");
            ++adopted;
        }
        emergencies += source == "emergency";
        late += ms >= 3000;
        overtime += ms > 10000;
        peak = std::max(peak, ms);
        ++decisions;
    }

    void check(const Json& footer, std::string version, int deals) const {
        auto key = version == "new" ? "bb100" : "old_bb100";
        require(std::abs(number(footer.at(key)) - net / (2.0 * deals)) < 1e-9, "wrong bb100");
        const auto& metrics = footer.at(version + "_stats");
        require(metrics.at("decisions") == decisions && metrics.at("scheduled") == scheduled &&
                metrics.at("adopted") == adopted && metrics.at("emergencies") == emergencies &&
                metrics.at("ge_3s") == late && metrics.at("gt_10s") == overtime &&
                metrics.at("statuses") == statuses && number(metrics.at("max_ms")) == peak,
                "decision summary disagrees with trace");
        // Arena does not log approximate flags or per-decision memory.
        // Check feasible bounds rather than inventing observations.
        const auto& passed = metrics.at("certified_local");
        require(passed.is_number_integer() && passed >= adopted-statuses.value("ok_multi_approx",0) && passed <= in_time_ok &&
                number(metrics.at("sampled_peak_mib")) >= 0, "invalid search or memory counters");
    }
};

const Json& hand_at(const Json& pair, int seat) {
    require(pair.is_array() && pair.size() == 2, "unpaired deal");
    const int a = integer(pair.at(0).at("seat"), 0, 1);
    const int b = integer(pair.at(1).at("seat"), 0, 1);
    require(a != b, "duplicate seat");
    return pair.at(a == seat ? 0 : 1);
}

void replay(const Json& hand, const Json* previous, const Deal& deal, int index,
            const std::string& opponent, const std::string& mode, Stats& totals, Library* library) {
    check_fields(hand, {"seat","net","actions","decisions","lbr_interpolations","cfr_trace","cfr_fallbacks","menu_trace"});
    const bool menu=opponent=="cfr-menu";
    require(menu==hand.contains("menu_trace"),"unexpected projection trace");
    if (menu) require(hand.at("menu_trace").is_array() &&
                      hand.at("menu_trace").size()==hand.at("decisions").size(),"bad projection length");
    require(hand.contains("cfr_trace")==totals.inspect_cfr &&
            hand.contains("cfr_fallbacks")==totals.inspect_cfr, "unexpected CFR trace");
    std::size_t external = 0;
    int fallbacks = 0;
    const int hero = integer(hand.at("seat"), 0, 1);
    const int net = integer(hand.at("net"), -10000, 10000);
    const auto& actions = hand.at("actions");
    const auto& trace = hand.at("decisions");
    require(actions.is_array() && actions.size() <= 256 && trace.is_array(), "invalid hand log");
    State s = State::start();
    std::size_t decision = 0;
    bool shared = previous != nullptr;
    for (std::size_t k = 0; k < actions.size(); ++k) {
        const auto token_text = actions.at(k).get<std::string>();
        const Action action = parse_action(token_text);
        require(s.legal(action) && token(action) == token_text, "illegal logged action");
        if (menu) {
            auto allowed=cfr_menu(s);
            require(std::find(allowed.begin(),allowed.end(),action)!=allowed.end(),"outside CFR menu");
            if (s.actor==hero) {
                const auto& m=hand.at("menu_trace").at(decision);
                require(m.is_array() && m.size()==3 && m.at(0)==k,"wrong menu event");
                auto moved=number(m.at(1)), clipped=number(m.at(2));
                require(clipped>=0 && moved>=clipped-1e-9 && moved<=1+1e-9,"wrong projection mass");
            }
        }
        const bool differs = shared && previous->at("actions").at(k) != actions[k];
        if (s.actor == hero) {
            totals.record(trace.at(decision++), s, mode);
            if (library) library->consider(s, deal.hands[hero], opponent, index, net, differs);
        } else {
            ++totals.opponent_actions;
            if (totals.inspect_cfr) {
                const auto& entry=hand.at("cfr_trace").at(external++);
                auto key=entry.at("mode").get<std::string>();
                require(entry.at("event")==k && entry.at("street")==s.street &&
                        (key=="exact" || key=="translated" || key=="uniform"), "invalid CFR event");
                auto& counts=totals.cfr_counts;
                counts[key]=counts.value(key,0)+1;
                fallbacks+=key=="uniform";
            }
        }
        if (differs) shared = false;
        advance(s, action, deal.board);
    }
    require(s.terminal && decision == trace.size(), "missing or extra decision");
    if (totals.inspect_cfr)
        require(hand.at("cfr_trace").is_array() && external==hand.at("cfr_trace").size() &&
                hand.at("cfr_fallbacks")==fallbacks, "inconsistent CFR hand");
    require(s.payoff(hero, deal.hands) == net && s.payoff(1 - hero, deal.hands) == -net,
            "logged payoff does not match deal");
    totals.net += net;
}

void scan(const std::string& path, Library& library) {
    std::ifstream in(path);
    require(bool(in), "cannot open arena file");
    const auto h = read(in);
    const auto seed = validate_header(h);
    const auto opponent = h.at("opponent").get<std::string>();
    const auto mode = h.at("mode").get<std::string>();
    const auto old = h.at("old").get<std::string>();
    const auto n = integer(h.at("deals"), 1, 100000000);
    const auto offset = integer(h.at("offset"), 0, 2000000000);
    Stats candidate, baseline;
    candidate.inspect_cfr=baseline.inspect_cfr=h.contains("opponent_release");
    for (int i = offset; i < offset + n; ++i) {
        const auto row = read(in);
        check_fields(row, {"index", "new", "old"});
        require(integer(row.at("index"), offset, offset + n - 1) == i &&
                row.contains("old") == !old.empty(), "wrong index or version");
        library.current_deal = derive(derive(seed, i), 0);
        const auto deal = Deal::from_seed(library.current_deal);
        for (int seat : {0, 1}) {
            const Json* previous = nullptr;
            if (!old.empty()) {
                previous = &hand_at(row.at("old"), seat);
                replay(*previous, nullptr, deal, i, opponent, old, baseline, nullptr);
            }
            replay(hand_at(row.at("new"), seat), previous, deal, i, opponent,
                   mode, candidate, &library);
        }
    }
    const auto footer = read(in);
    for (const auto& [k, v] : h.items()) require(footer.at(k) == v, "mismatched footer");
    const bool cfr=opponent=="cfr" || opponent=="cfr-menu";
    require(footer.size() == h.size() + (old.empty() ? 3 : 6) + cfr &&
            number(footer.at("elapsed_s")) >= 0, "unexpected summary");
    if (cfr) {
        const auto& counts = footer.at("external_actions");
        check_fields(counts, {"exact","translated","uniform","fallback"});
        std::int64_t actions = 0;
        for (const auto& [k, v] : counts.items()) {
            require(v.is_number_unsigned() && v <= 2147483647, "bad CFR count");
            if (k != "fallback") actions += v.get<int>();
        }
        require(actions == candidate.opponent_actions + baseline.opponent_actions &&
                counts.value("fallback", 0) == counts.value("uniform", 0), "wrong CFR counters");
        if (candidate.inspect_cfr)
            for (std::string k : {"exact","translated","uniform"})
                require(counts.value(k,0)==candidate.cfr_counts.value(k,0)+baseline.cfr_counts.value(k,0),
                        "CFR trace disagrees with summary");
    }
    candidate.check(footer, "new", n);
    if (!old.empty()) {
        baseline.check(footer, "old", n);
        require(std::abs(number(footer.at("delta_bb100")) -
                (candidate.net - baseline.net) / (2.0 * n)) < 1e-9, "wrong paired delta");
    }
    require(in.peek() == EOF && in.eof() && !in.bad(), "extra rows or read failure");
}

} // namespace

int main(int argc, char** argv) {
    if (argc < 2) {
        std::cerr << "usage: build/mine FILE.jsonl ...\n";
        return 2;
    }
    try {
        Library library;
        std::set<std::string> inputs(argv + 1, argv + argc);
        for (const auto& path : inputs) scan(path, library);
        library.print(); // never emit partial results if any input failed
        return 0;
    } catch (const Json::exception&) {
        std::cerr << "mine: invalid arena schema or JSON\n";
        return 1;
    } catch (const std::exception& error) {
        std::cerr << "mine: " << error.what() << '\n';
        return 1;
    }
}
