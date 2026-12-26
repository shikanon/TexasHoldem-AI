#include "hu/decision.hpp"

#include <algorithm>
#include <chrono>
#include <filesystem>
#include <iostream>
#include <set>
#include <thread>

using namespace hu;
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
    privacy(argc > 1 ? argv[1] : ".local/models/river.onnx");
    std::cout << "Controller: idempotency, public history, IPC faults, recovery and privacy passed\n";
    return 0;
} catch (const std::exception& e) {
    std::cerr << "Controller test failed: " << e.what() << '\n';
    return 1;
}
