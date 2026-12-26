#include "hu/river.hpp"

#include <algorithm>
#include <chrono>
#include <iomanip>
#include <iostream>

using namespace hu;

namespace {

void require(bool ok, const char* message) {
    if (!ok) throw std::runtime_error(message);
}

template<class F>
void rejects(F f) {
    try {
        f();
    } catch (const std::invalid_argument&) {
        return;
    }
    throw std::runtime_error("accepted invalid input");
}

// Keep in sync with the independent scalar/token fixtures in verify_onnx.py.
std::vector<State> fixtures(int button) {
    const State start = State::start(button);
    State limp = start;
    limp.act({Kind::Call});
    State flop = start;
    flop.act({Kind::Raise, 250});
    flop.act({Kind::Call});
    flop.reveal({card("As"), card("7d"), card("3c")});
    flop.act({Kind::Raise, 415}); // off-tree 83%, only the history token is rounded
    State turn = flop;
    turn.act({Kind::Call});
    turn.reveal({card("As"), card("7d"), card("3c"), card("Ts")});
    State river = turn;
    river.act({Kind::Raise, 500});
    river.act({Kind::Call});
    river.reveal({card("As"), card("7d"), card("3c"), card("Ts"), card("2c")});
    river.act({Kind::Raise, 2700});
    State short_stack = start;
    short_stack.act({Kind::Raise, 9800});
    State jam = short_stack;
    jam.act({Kind::Raise, 10000});
    State long_line = start;
    for (int to = 250; to <= 5500; to += 150) long_line.act({Kind::Raise, to});
    State checked = start;
    checked.act({Kind::Raise, 250});
    checked.act({Kind::Call});
    for (int size : {3, 4, 5}) {
        checked.reveal(Board(river.board.begin(), river.board.begin() + size));
        checked.act({Kind::Check});
        if (size < 5) checked.act({Kind::Check});
    }
    return {start, limp, flop, turn, river, short_stack, jam, long_line, checked};
}

void validate(const State& state, const Dist& d) {
    double total = 0;
    for (auto a : d) {
        require(state.legal(a.action), "illegal action");
        require(std::isfinite(a.prob) && a.prob >= 0, "invalid probability");
        require(std::count_if(d.begin(), d.end(), [a](const Choice& b) {
            return a.action == b.action;
        }) == 1, "unmerged bucket");
        total += a.prob;
    }
    require(std::abs(total - 1) < 1e-12, "invalid probability sum");
}

double compare(const Dist& one, const Dist& other) {
    require(one.size() == other.size(), "different support sizes");
    double maximum = 0;
    for (auto a : one) maximum = std::max(maximum, std::abs(a.prob - prob(other, a.action)));
    require(maximum <= 1e-4, "policy mismatch");
    return maximum;
}

void dump_row(int id, Hand h, const Dist& d) {
    std::cout << id << ' ' << h[0] << ' ' << h[1];
    for (auto x : d)
        std::cout << ' ' << (x.action.kind == Kind::Raise ? x.action.to : static_cast<int>(x.action.kind))
                  << ' ' << std::setprecision(17) << x.prob;
    std::cout << '\n';
}

void benchmark(River& model, int threads, int batch, int repeats) {
    require(batch > 0 && batch <= 1326 && repeats > 0, "invalid benchmark parameters");
    const auto states = fixtures(0);
    State unopened = states[2];
    unopened.history.pop_back();
    unopened = State::replay(unopened.board, unopened.history);
    model.predict(states[0], {5, 6}); // exclude session startup and first inference
    std::cout << "threads,batch,trial,street,actions,combos,milliseconds\n";
    for (const auto& s : {states[0], unopened, states[2], states[3], states[4]}) {
        for (int trial = 1; trial <= repeats; ++trial) {
            const auto start = std::chrono::steady_clock::now();
            const auto all = model.predict_all(s, batch);
            const auto elapsed = std::chrono::steady_clock::now() - start;
            int count = 0;
            for (const auto& d : all) {
                if (d.empty()) continue;
                ++count;
                validate(s, d);
            }
            std::cout << threads << ',' << batch << ',' << trial << ',' << s.street << ','
                      << s.history.size() << ',' << count << ','
                      << std::chrono::duration<double, std::milli>(elapsed).count() << '\n';
        }
    }
}

} // namespace

int main(int argc, char** argv) try {
    const std::string path = argc > 1 ? argv[1] : ".local/models/river.onnx";
    const std::string mode = argc > 2 ? argv[2] : "";
    if (mode == "--bench") {
        require(argc == 6, "usage: river_test model --bench threads batch_size repeats");
        const auto threads = std::stoi(argv[3]);
        River model(path, threads);
        benchmark(model, threads, std::stoi(argv[4]), std::stoi(argv[5]));
        return 0;
    }
    const bool dump_all = mode == "--dump-all";
    const bool dump = dump_all || mode == "--dump";
    require(mode.empty() || dump, "unknown test option");
    River model(path);
    const auto states = fixtures(0), swapped = fixtures(1);
    const Hand hero{card("Ah"), card("Ad")};
    const Hand suited{card("Kh"), card("Qh")};
    double worst = 0;
    for (int id = 0; id < static_cast<int>(states.size()); ++id) {
        const auto& s = states[id];
        const bool full = dump_all || id == 0 || id == 2;
        for (Hand hand : {hero, suited, Hand{card("9s"), card("5c")}}) {
            const auto d = model.predict(s, hand);
            validate(s, d);
            compare(d, model.predict(swapped[id], hand));
            compare(d, model.predict(s, {hand[1], hand[0]}));
            if (id == 5) require(d.size() == 3 && d.back().action.to == 10000, "short raise");
            if (id == 6) require(d.size() == 2, "raise after all-in");
            if (dump && !full) dump_row(id, hand, d);
        }
        if (!full) continue;
        const auto start = std::chrono::steady_clock::now();
        const auto all = model.predict_all(s);
        const auto ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - start);
        require(all.size() == 1326, "wrong table size");
        int count = 0, singles = 0;
        for (int i = 0; i < 1326; ++i) {
            const Hand h = hand_of(i);
            if (blocked(h, s.board)) {
                require(all[i].empty(), "board collision");
                continue;
            }
            ++count;
            validate(s, all[i]);
            if (i % 17 == 0 || h[0] % 13 == h[1] % 13 || h == suited) {
                worst = std::max(worst, compare(all[i], model.predict(s, h)));
                ++singles;
            }
            if (dump) dump_row(id, h, all[i]);
        }
        const int available = 52 - s.board_size();
        require(count == available * (available - 1) / 2, "wrong number of unblocked combos");
        if (!dump) std::cout << "street=" << s.street << " count=" << count << " singles=" << singles
                             << " batch64_ms=" << ms.count() << " max_abs_diff=" << worst << '\n';
    }

    State bad = states[2];
    bad.history.back().paid--;
    rejects([&] { model.predict(bad, hero); });
    bad = states[2];
    bad.bet[1]--;
    rejects([&] { model.predict(bad, hero); });
    bad = states[2];
    bad.act({Kind::Fold});
    rejects([&] { model.predict(bad, hero); });
    rejects([&] { model.predict(states[2], {card("As"), card("Kc")}); });
    rejects([&] { model.predict(states[0], {5, 5}); });
    rejects([&] { model.predict(states[0], {-1, 52}); });
    rejects([&] { model.predict_all(states[0], 0); });
    int calls=0;
    auto cancelled=model.predict_all(states[0],8,[&]{return ++calls==2;});
    require(cancelled.empty() && calls==2, "returning partial policy after cancellation");
    // Unpaired hands have a unique rank order, independent of suit labels.
    State suit_swap = states[2];
    for (auto& c : suit_swap.board) c = (c + 13) % 52;
    compare(model.predict(states[2], suited),
            model.predict(suit_swap, {(suited[0] + 13) % 52, (suited[1] + 13) % 52}));
    return 0;
} catch (const std::exception& error) {
    std::cerr << error.what() << '\n';
    return 1;
}
