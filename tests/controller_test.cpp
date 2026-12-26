#include "hu/decision.hpp"
#include "hu/search_memory.hpp"

#include <algorithm>
#include <chrono>
#include <filesystem>
#include <iostream>
#include <set>
#include <thread>

using namespace hu;
#ifdef HU_TEST_MEMORY
namespace hu::memory {
// Only the test controller uses this hook, never an environment variable.
int polls_until_critical=-1;
Level test_pressure(Level real) {
    if (polls_until_critical>0 && --polls_until_critical==0) return Level::critical;
    return real;
}
}
#endif
namespace {
using namespace std::chrono_literals;

void check(bool ok, const char* what) {
    if (!ok) throw std::runtime_error(what);
}
template<class F>
void rejects(F f) {
    try { f(); } catch (const std::invalid_argument&) { return; }
    throw std::runtime_error("bad input was accepted");
}

void send(const Json& reply) {
    auto data = Json::to_msgpack(reply);
    uint32_t len = uint32_t(data.size());
    std::cout.write(reinterpret_cast<const char*>(&len), sizeof(len));
    std::cout.write(reinterpret_cast<const char*>(data.data()), len).flush();
}

// Executed via the production controller's process boundary. Check exactly
// what crossed the wire, not just whether two outputs happened to agree.
void check_visibility(const Json& request, bool search) {
    std::set<std::string> fields = {"actions", "board", "button", "sequence"};
    if (search) fields.insert({"deadline", "committed", "wide"});
    else fields.insert("hand");
    if (search && request.value("plan",false)) {
        check(decode(request).street==3, "plan searched before river");
        fields.insert("plan");
        if (request.value("robust",false)) fields.insert("robust");
    }
    if (search && request.value("defense",false)) {
        const auto s = decode(request);
        check(s.street==3 && s.call() && !s.stack[1-s.actor], "unexpected defense search");
        fields.insert("defense");
    }
    for (const auto& [key, value] : request.items())
        check(fields.erase(key) == 1, "unexpected field in worker request");
    check(fields.empty(), "incomplete worker request");
}

Json table(const State& s) {
    auto rows = Json::array();
    auto chosen = s.call() ? Action{Kind::Call} : Action{Kind::Raise, s.min_to()};
    for (int i = 0; i < 1326; ++i)
        rows.push_back(blocked(hand_of(i), s.board) ? Json::array() : encode(Dist{{chosen, 1}}));
    return rows;
}

int fixture_worker(const std::string& fault, bool search) {
    uint32_t len;
    while (std::cin.read(reinterpret_cast<char*>(&len), sizeof(len))) {
        if (len == 0 || len > 2u << 20) return 2;
        std::vector<uint8_t> bytes(len);
        if (!std::cin.read(reinterpret_cast<char*>(bytes.data()), len)) return 2;
        auto q = Json::from_msgpack(bytes);
        check_visibility(q, search);
        auto s = decode(q);
        const auto seq = q.at("sequence").get<uint64_t>();
        Json response = {{"sequence", seq}};
        const auto injected = [&](const std::string& kind) {
            return seq == 1 && fault == (search ? "search_" : "base_") + kind;
        };
        if (injected("exit")) return 57;
        if (injected("hang")) std::this_thread::sleep_for(5s);
        if (injected("stale")) response["sequence"] = seq + 1;
        if (injected("truncated")) {
            std::cout.write(reinterpret_cast<char*>(&len), sizeof(len)).put('X').flush();
            return 0;
        }
        if (injected("error")) {
            response["error"] = "injected failure";
        } else if (!search) {
            auto h = q.at("hand").get<Hand>();
            check(h[0] < h[1] && !blocked(h, s.board), "bad visible hand");
            Action a{s.call() ? Kind::Call : Kind::Check};
            if (injected("illegal")) a = {Kind::Raise, 1};
            response["result"] = encode(Dist{{a, 1}});
        } else {
            if (fault == "reuse" && seq == 2) {
                auto prior = s.history;
                prior.resize(prior.size() - 2);
                auto before = State::replay(s.board, prior, s.button);
                const auto& committed = q.at("committed");
                check(committed.size() == 1 && committed.at(std::to_string(prior.size())) == table(before),
                      "missing or changed full root policy");
            } else check(q.at("committed").empty(), "stale policy in new hand");
            auto rows = table(s);
            if (injected("partial")) rows.erase(rows.end()-1);
            const double gap = injected("negative") ? -1 : injected("loose") ? .31 : .1;
            response["result"] = {{"status","ok"}, {"approximate",injected("approximate")},
                                  {"gap_pct",gap}, {"root",std::move(rows)}};
            if (q.value("plan",false) && !injected("missing_plan")) {
                auto& result=response["result"];
                result["locked"]=injected("lock")?1:0;
                result["extended"]=false;
                result["gap_scope"]=injected("scope")?"subtree":"river_root";
                if (q.value("robust",false) && !injected("missing_guard")) {
                    const bool direct=s.call() && !s.stack[1-s.actor] &&
                        s.history.at(s.history.size()-2).street<3;
                    result["opening_guard"]=injected("wrong_parent")?!direct:direct;
                    result["guard_mix"]=injected("mix")?1.01:direct?.9:0.;
                    result["guard_bound_pct"]=injected("high")?.011:direct?.006:0.;
                    result["guard_stress_pct"]=injected("stress")?.11:direct?.09:0.;
                }
            }
            if (q.value("defense",false) && !injected("missing_guard")) {
                auto& result = response["result"];
                result["defense_mix"] = injected("mix") ? 1.1 : .9;
                result["full_br_chips"] = injected("regression") ? 940 : 960;
                result["bound_vs_base_chips"] = injected("bound") ? 110 : 60;
                result["full_bound_vs_base_chips"] = 100;
                result["gap_scope"] = injected("scope") ? "post_jam" : "pre_jam_parent";
                result["defense_before"] = {{"br_chips",1000},{"jam_chips",900}};
                result["defense_after"] = {{"br_chips",injected("risk") ? 1100 : 950},
                                            {"jam_chips",injected("jam_risk") ? 920 : 850}};
            }
        }
        send(response);
    }
    return 0;
}

const Hand hole{card("5c"), card("6d")};
const Hand other{card("Qh"), card("Kd")};
const Board board = parse_cards("Kh9h4c2sAs");
std::string executable;

Config config(std::string fixture, std::string mode = "base") {
    Config cfg;
    cfg.executable = executable;
    cfg.model = fixture;
    cfg.mode = mode;
    cfg.limit_ms = 350;
    return cfg;
}

State river() {
    State s;
    advance(s, {Kind::Call}, board);
    for (int i = 0; i < 5; ++i) advance(s, {Kind::Check}, board);
    return s;
}

Decision choose(Controller& ctrl, const State& s, Rng& rng, Hand h = hole) {
    auto start = now_ms();
    auto d = ctrl.choose(s, h, rng);
    check(now_ms() - start < 1200, "did not isolate stuck child");
    check_policy(s, d.policy);
    check(s.legal(d.action) && prob(d.policy, d.action) > 0, "invalid submitted action");
    return d;
}

void commitments() {
    Controller ctrl(config("normal"));
    Rng rng(123), expected(123);
    State s;
    auto first = choose(ctrl, s, rng);
    check(first.stats["source"] == "river_v3" && first.action.kind == Kind::Call, "base failed");
    expected();
    auto repeat = choose(ctrl, s, rng, Hand{hole[1], hole[0]});
    check(repeat.json() == first.json() && rng == expected, "repeat sampled or recomputed");
    rejects([&] { ctrl.choose(s, other, rng); });
    rejects([&] { ctrl.choose(State::start(1), hole, rng); });
    State divergent;
    divergent.act({Kind::Raise, 250});
    divergent.act({Kind::Raise, 600});
    rejects([&] { ctrl.choose(divergent, hole, rng); });
    s.act(first.action);
    s.act({Kind::Raise, 250});
    check(choose(ctrl, s, rng).action.kind == Kind::Call, "valid continuation rejected");
    ctrl.new_hand();
    check(choose(ctrl, divergent, rng, other).stats["source"] == "river_v3", "hand reset failed");

    ctrl.new_hand();
    auto good = river();
    for (int i = 0; i < 5; ++i) {
        auto bad = good;
        if (i == 0) ++bad.stack[0];
        if (i == 1) ++bad.history.front().paid;
        if (i == 2) bad.board.back() = bad.board.front();
        if (i == 3) bad.actor ^= 1;
        if (i == 4) bad.terminal = true;
        rejects([&] { ctrl.choose(bad, hole, rng); });
    }
    rejects([&] { ctrl.choose(good, {board[0], hole[0]}, rng); });
    rejects([&] { ctrl.choose(good, {hole[0], hole[0]}, rng); });
    rejects([&] { ctrl.choose(good, {-1, 4}, rng); });
    check(choose(ctrl, good, rng).stats["source"] == "river_v3", "invalid request polluted stream");
}

void recoveries() {
    Rng rng(987);
    for (auto kind : {"exit", "hang", "truncated", "stale", "error", "illegal"}) {
        Controller ctrl(config("base_" + std::string(kind)));
        auto d = choose(ctrl, State{}, rng);
        check(d.stats["source"] == "emergency" && d.stats["status"] == "base_failed" &&
              d.action.kind == Kind::Fold, "base fault did not preserve emergency fold");
        auto after = rng;
        check(choose(ctrl, State{}, rng).json() == d.json() && after == rng, "replayed emergency");
        // stop() is deliberately non-blocking. Allow the OS to reap the
        // killed process before expecting a replacement on a fresh deal.
        std::this_thread::sleep_for(20ms);
        ctrl.new_hand();
        check(choose(ctrl, State{}, rng).stats["source"] == "river_v3", "base did not recover");
    }
    Controller ctrl(config("base_exit", "river"));
    auto s = river();
    auto fallback = choose(ctrl, s, rng);
    check(fallback.stats["source"] == "emergency" && fallback.action.kind == Kind::Check,
          "free emergency should check");
    s.act(fallback.action);
    s.act({Kind::Raise, 100});
    std::this_thread::sleep_for(20ms);
    auto after = choose(ctrl, s, rng);
    check(after.stats["source"] == "river_v3" && after.stats["status"] == "unreliable_history",
          "prior emergency was treated as a modeled action");
}

void search_paths() {
    Rng rng(71);
    auto s = river();
    for (auto kind : {"hang", "exit", "partial", "stale", "negative", "loose"}) {
        Controller ctrl(config("search_" + std::string(kind), "river"));
        auto d = choose(ctrl, s, rng);
        check(d.stats["status"] == "search_failed" && d.stats["source"] == "river_v3" &&
              d.action.kind == Kind::Check, "search failure discarded the base policy");
        std::this_thread::sleep_for(20ms);
        ctrl.new_hand();
        check(choose(ctrl, s, rng).stats["source"] == "experimental_dcfr", "search failed to recover");
    }
    for (const auto& cfg : {config("normal", "shadow"), config("search_approximate", "river")}) {
        Controller ctrl(cfg);
        auto d = choose(ctrl, s, rng);
        check(d.stats["source"] == "river_v3" && d.action.kind == Kind::Check,
              "uncertified candidate replaced base policy");
    }
    Controller ctrl(config("reuse", "river"));
    auto first = choose(ctrl, s, rng);
    check(first.stats["source"] == "experimental_dcfr" && first.action == Action{Kind::Raise, 100},
          "did not adopt a valid complete root");
    s.act(first.action);
    s.act({Kind::Raise, 300});
    auto next = choose(ctrl, s, rng);
    check(next.stats["source"] == "experimental_dcfr" && next.action.kind == Kind::Call,
          "lost committed strategy on next decision");
}

void defense_paths() {
    Rng rng(736);
    auto river_start = river();
    auto ordinary = river_start;
    ordinary.act({Kind::Raise, 150});
    auto all_in = river_start;
    all_in.act({Kind::Raise, all_in.max_to()});
    State earlier;
    earlier.act({Kind::Raise, earlier.max_to()});
    Controller ctrl(config("normal", "defense"));
    for (const auto& s : {State{}, earlier, river_start, ordinary}) {
        ctrl.new_hand();
        auto decision = choose(ctrl, s, rng);
        check(decision.stats["source"] == "river_v3" && decision.stats["scheduled"] == false,
              "defense changed a non-jam or pre-river decision");
    }
    ctrl.new_hand();
    auto d = choose(ctrl, all_in, rng);
    check(d.stats["scheduled"] == true && d.stats["source"] == "experimental_dcfr" &&
          d.stats["gap_scope"] == "pre_jam_parent", "missing guarded defense");
    check(choose(ctrl, all_in, rng).json() == d.json(), "defense was not committed");
    for (auto kind : {"mix", "regression", "bound", "scope", "risk", "jam_risk", "missing_guard", "approximate", "hang"}) {
        Controller broken(config("search_" + std::string(kind), "defense"));
        auto fallback = choose(broken, all_in, rng);
        check(fallback.stats["source"] == "river_v3" && fallback.action.kind == Kind::Call,
              "unchecked defense replaced base");
    }
}

void memory_paths() {
    using namespace hu::memory;
    static_assert(level(1)==Level::normal && level(2)==Level::warning &&
                  level(4)==Level::critical && level(6)==Level::critical);
    static_assert(level(-1)==Level::unknown && level(0)==Level::unknown);
    static_assert(limits(Level::critical,2).lanes==0 && limits(Level::unknown,2).stop_mib==512);
    Guard guard;
    auto reason=[&](Level p,long mib,double now) {
        auto r=guard.check(p,mib,now);
        return std::string_view(r ? r : "");
    };
    check(!guard.check(Level::normal,5499,1), "normal search disabled");
    check(reason(Level::normal,-1,1)=="footprint_unknown", "missing footprint counted as zero");
    check(!guard.check(Level::warning,511,2) && !guard.check(Level::warning,511,3),
          "warning disabled bounded search");
    check(reason(Level::critical,60,5)=="critical", "missed critical");
    check(reason(Level::warning,60,30004)=="cooldown", "lost cooldown");
    check(!guard.check(Level::warning,60,30005), "warning incorrectly extended cooldown");
    check(reason(Level::warning,512,30006)=="footprint_cap", "warning cap");
    check(!guard.check(Level::normal,100,60006), "failed to recover");
    check(reason(Level::normal,5500,60007)=="footprint_cap", "normal cap");
#ifdef HU_TEST_MEMORY
    auto s=river();
    s.act({Kind::Raise,s.max_to()});
    Rng rng(97);
    Controller ctrl(config("search_hang","defense"));
    polls_until_critical=5; // initial check, two writes, then wait on the stalled search
    auto response=choose(ctrl,s,rng);
    check(response.stats.at("source")=="river_v3" && response.action.kind==Kind::Call &&
          response.stats.at("status")=="memory_pressure" && response.stats.at("memory_reason")=="critical",
          "mid-search pressure failed to preserve base policy");
    ctrl.new_hand();
    check(choose(ctrl,s,rng).stats.at("memory_reason")=="cooldown","new hand lost protection");
    polls_until_critical=-1;
#endif
}

void plan_paths(const std::string& model) {
    for (const auto* kind:{"scope","lock","missing_plan","loose","partial"}) {
        Controller broken(config("search_"+std::string(kind),"plan"));
        Rng rng(51);
        auto start=river();
        auto first=choose(broken,start,rng);
        check(first.stats.at("source")=="river_v3" && first.stats.at("status")=="search_failed",
              "malformed plan adopted");
        start.act(first.action);
        start.act({Kind::Raise,121});
        check(choose(broken,start,rng).stats.at("status")=="plan_abandoned",
              "resumed a plan after falling back");
    }
    Controller mock(config("reuse","plan"));
    Rng rng(51);
    auto start=river();
    auto first=choose(mock,start,rng);
    check(first.stats.at("source")=="experimental_dcfr","plan request leaked private data");
    start.act(first.action);
    start.act({Kind::Raise,300});
    check(choose(mock,start,rng).stats.at("source")=="experimental_dcfr","missing plan commitment");
    auto cfg=config(model,"plan");
    cfg.limit_ms=2550;
    Controller real(cfg);
    real.warmup();
    const Hand h={card("As"),card("Kd")};
    const auto root=decode({{"board","Ts4d9d8c2s"},{"actions",{"c","x","x","x","x","x"}}});
    for (int amount:{121,150}) {
        real.new_hand();
        State s=root;
        Rng stream(51);
        const auto d=real.choose(s,h,stream);
        check(d.action.kind==Kind::Check && d.stats.at("source")=="experimental_dcfr" &&
              d.stats.at("plan_solves")==1,"missing real river plan");
        s.act(d.action);
        s.act({Kind::Raise,amount});
        auto next=real.choose(s,h,stream);
        auto& j=next.stats;
        check(j.at("status")=="ok" && j.at("source")=="experimental_dcfr" &&
              j.at("plan_reused")==(amount==150) && j.at("extended")==(amount==121) &&
              j.at("plan_solves")==(amount==121?2:1) && j.at("locked")==(amount==121?1:0),
              "worker did not retain or extend the committed plan");
        check(real.choose(s,h,stream).json()==next.json(),"plan replay not idempotent");
    }
}

void robust_paths(const std::string& model) {
    auto direct=river();
    direct.act({Kind::Raise,direct.max_to()});
    Rng rng(199);
    for (const auto* kind:{"mix","wrong_parent","high","stress","missing_guard","scope"}) {
        Controller broken(config("search_"+std::string(kind),"robust"));
        const auto d=choose(broken,direct,rng);
        check(d.stats.at("source")=="river_v3" && d.stats.at("status")=="search_failed",
              "unverified opening response adopted");
    }
    Controller mock(config("normal","robust"));
    check(choose(mock,direct,rng).stats.at("source")=="experimental_dcfr",
          "private hand leaked or valid robust IPC rejected");
    Controller broken(config("search_missing_guard","robust"));
    auto start=river();
    auto d=choose(broken,start,rng);
    check(d.stats.at("source")=="river_v3","incomplete robust response adopted");
    start.act(d.action);
    start.act({Kind::Raise,start.max_to()});
    check(choose(broken,start,rng).stats.at("status")=="plan_abandoned",
          "resumed guarded plan after prior fallback");
    Controller after_check(config("normal","robust"));
    check(choose(after_check,start,rng).stats.at("opening_guard")==false,
          "after-check jam misclassified as opening shove");
    auto cfg=config(model,"robust");
    cfg.limit_ms=2550;
    Controller real(cfg);
    real.warmup();
    const auto s=decode({{"board","AdAs4h4c7d"},
        {"actions",{"r250","r1125","c","x","r1125","c","x","r2250","c","r5500"}}});
    const auto jam=real.choose(s,hole,rng);
    const auto& info=jam.stats;
    check(info.at("status")=="ok" && info.at("source")=="experimental_dcfr" &&
          info.at("opening_guard")==true && info.at("guard_mix")>0 &&
          info.at("guard_bound_pct")<=.01 && info.at("guard_stress_pct")<=.1 &&
          info.at("gap_pct")<=.11 && info.at("locked")==0,"missing bounded real opening solve");
    check(real.choose(s,hole,rng).json()==jam.json(),"robust replay changed the committed response");
}

void privacy(const std::string& model) {
    auto cfg = config(model);
    cfg.limit_ms = 2000;
    Controller real(cfg);
    real.warmup();
    auto play = [&](const Deal& deal) {
        real.new_hand();
        Rng rng(481);
        State s;
        advance(s, {Kind::Call}, deal.board);
        advance(s, {Kind::Check}, deal.board);
        check(s.board.size() == 3 && s.actor == 1, "bad flop fixture");
        auto d = choose(real, s, rng, deal.hands[s.actor]);
        check(d.stats["source"] == "river_v3", "real worker unavailable");
        return std::pair(d.action, encode(d.policy));
    };
    Deal a{{other, hole}, board};
    Deal b = a;
    b.hands[0] = {card("Tc"), card("Ts")};
    b.board[3] = card("9c");
    b.board[4] = card("2h");
    check(play(a) == play(b), "opponent cards or future runout influenced the real decision");
}
} // namespace

int main(int argc, char** argv) try {
    if (argc == 5 && std::string_view(argv[1]) == "--worker") {
        const bool search = std::string_view(argv[2]) == "search";
        const std::string model = argv[3];
        if (model.ends_with(".onnx")) {
            Config cfg;
            cfg.model = model;
            cfg.threads = std::stoi(argv[4]);
            return worker(cfg, search);
        }
        return fixture_worker(model, search);
    }
    executable = std::filesystem::absolute(argv[0]).string();
    commitments();
    recoveries();
    search_paths();
    defense_paths();
    memory_paths();
    plan_paths(argc > 1 ? argv[1] : ".local/models/river.onnx");
    robust_paths(argc > 1 ? argv[1] : ".local/models/river.onnx");
    privacy(argc > 1 ? argv[1] : ".local/models/river.onnx");
    std::cout << "Controller: idempotency, public history, IPC faults, recovery and privacy passed\n";
    return 0;
} catch (const std::exception& e) {
    std::cerr << "Controller test failed: " << e.what() << '\n';
    return 1;
}
