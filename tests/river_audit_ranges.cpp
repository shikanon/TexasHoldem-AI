// Rebuild the frozen public reach fixtures offline. Redirect stdout to a new
// file for inspection, never rebuild ranges when comparing model versions.
// clang++ -O3 -std=c++20 -Iinclude -isystem .local/include tests/river_audit_ranges.cpp build/{game,common,river}.o -L.local/onnx/lib -lonnxruntime -Wl,-rpath,@executable_path/../.local/onnx/lib -o build/river_audit_ranges
#include "hu/decision.hpp"
#include "hu/range.hpp"
#include "hu/river.hpp"
#include <iostream>
#include <map>

using namespace hu;
namespace {
struct Spot {
    const char *id, *board;
    std::vector<std::string> actions;
};
const Spot spots[] = {
    {"srp_dry", "Kd7c2s5h9d", {"r250","c","x","r250","c","x","x"}},
    {"limped_paired", "9h9d6c3cTs", {"c","x","r150","c","x","r250","c","x"}},
    {"threebet_flush", "AhJh4sTh2c", {"r250","r1125","c","r1125","c","x","x","r3375"}},
    {"short_straight", "8d7s4h9c6d", {"r250","r1125","c","x","r1688","c","r2813","c"}},
    {"face_bet", "QhTc8cKs3c", {"r250","c","x","x","r750","c","x","r1500"}},
    {"face_jam", "AdAs4h4c7d", {"r250","r1125","c","x","r1125","c","x","r2250","c","r5500"}}
};
}
int main() try {
    River net(".local/models/river-compact.onnx");
    std::map<std::string,PolicyTable> cache;
    Json cases = Json::array();
    for (const auto& spot:spots) {
        State s = State::start();
        auto board = parse_cards(spot.board);
        Ranges r{};
        for (auto& seat : r) seat.fill(1./1326);
        for (auto& t : spot.actions) {
            auto key = encode(s).dump();
            if (!cache.contains(key)) cache.emplace(key, net.predict_all(s,128));
            Action action = parse_action(t);
            if (condition(r[s.actor], s, cache.at(key), action))
                throw std::runtime_error("interpolated prefix: " + key + " " + t);
            advance(s, action, board);
        }
        if (s.terminal || s.street != 3) throw std::runtime_error("expected river root");
        for (auto& seat : r) normalize(seat,s.board);
        auto spot_json = encode(s);
        spot_json["id"] = spot.id;
        spot_json["ranges"] = r;
        cases.push_back(spot_json);
        std::cerr << spot.id << " pot " << s.pot() << '\n';
    }
    std::cout << cases.dump() << '\n';
} catch (const std::exception& e) { std::cerr << e.what() << '\n'; return 1; }
