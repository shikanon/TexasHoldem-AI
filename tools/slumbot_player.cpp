// Offline HU100-v1 base-policy adapter. This executable has no network code.
// 200 BB is used for Slumbot. --stack 10000 allows a byte-for-byte comparison
// of sampled actions and policy distributions with the frozen hu batch program.
// clang++ -std=c++20 -O3 -Iinclude -isystem .local/include tools/slumbot_player.cpp build/{game,river,common}.o -L.local/onnx/lib -lonnxruntime -Wl,-rpath,@executable_path/../.local/onnx/lib -o build/slumbot_player
#include "hu/decision.hpp"
#include "hu/river.hpp"
#include <algorithm>
#include <iostream>
#include <optional>
#include <stdexcept>
#include <string>

namespace {
using namespace hu;

Json decide(River& model, Rng& rng, int initial, const Json& request) {
    const double t = now_ms();
    if (!request.is_object()) throw std::invalid_argument("expected a public decision object");
    for (const auto& [key, unused] : request.items()) {
        if (key!="button" && key!="hand" && key!="board" && key!="actions")
            throw std::invalid_argument("unexpected decision field");
    }
    auto button = request.value("button",Json(0));
    if (!button.is_number_integer() || (button!=0 && button!=1))
        throw std::invalid_argument("invalid button");
    auto s = State::start(button.get<int>(),initial);
    const auto board = parse_cards(request.value("board",""));
    const auto& actions = request.at("actions");
    if (!actions.is_array() || actions.size()>256) throw std::invalid_argument("bad action list");
    for (const auto& a : actions) advance(s,parse_action(a.get<std::string>()),board);
    s.reveal(board);
    s.validate();
    if (s.terminal) throw std::invalid_argument("hand is finished");
    auto hole = parse_cards(request.at("hand").get<std::string>());
    if (hole.size()!=2) throw std::invalid_argument("expected two hole cards");
    if (hole[0]>hole[1]) std::swap(hole[0],hole[1]);
    auto policy = model.predict(s,{hole[0],hole[1]});
    check_policy(s,policy);
    auto a = sample(policy,rng);
    return {{"action",token(a)},{"policy",encode(policy)},{"actor",s.actor},
            {"initial",initial},{"stack",s.stack},{"street",s.street},{"pot",s.pot()},
            {"bet",s.bet},{"min_to",s.min_to()},{"max_to",s.max_to()},{"call",s.call()},
            {"event",s.history.size()},{"source","river_v3"},{"elapsed_ms",now_ms()-t}};
}
}

int main(int argc,char** argv) try {
    using namespace hu;
    std::string path;
    std::optional<std::uint64_t> seed;
    int initial = 20000;
    for (int i=1; i<argc; i+=2) {
        if (i+1==argc) throw std::invalid_argument("missing option value");
        const std::string flag=argv[i],value=argv[i+1];
        if (flag=="--model" && path.empty()) path=value;
        else if (flag=="--seed" && !seed) {
            const auto n=Json::parse(value);
            if (!n.is_number_unsigned()) throw std::invalid_argument("expected unsigned seed");
            seed=n.get<std::uint64_t>();
        }
        else if (flag=="--stack" && (value=="10000" || value=="20000")) initial=std::stoi(value);
        else throw std::invalid_argument("unknown option or invalid value");
    }
    if (path.empty() || !seed) throw std::invalid_argument("usage: slumbot_player --model PATH --seed N [--stack 10000|20000]");
    River model(path,2);
    Rng rng(*seed);
    for (std::string s;std::getline(std::cin,s);) {
        try {
            if (s.size()>65536) throw std::invalid_argument("oversize decision");
            std::cout<<decide(model,rng,initial,Json::parse(s)).dump()<<std::endl;
        } catch (const std::exception& e) {
            std::cout<<Json{{"error",e.what()}}.dump()<<std::endl;
        }
    }
} catch (const std::exception& e) {std::cerr<<e.what()<<'\n';return 1;}
