// No network access. One dedicated 200 BB controller for each experimental
// arm. Only the public prefix and the client's two private cards are accepted.
#include "hu/decision.hpp"
#include <filesystem>
#include <iostream>

using namespace hu;

int main(int argc,char** argv) try {
    if (argc!=4) throw std::invalid_argument("usage: slumbot_multi robust|multi MODEL SEED");
    Config c;
    c.mode=argv[1]; c.model=argv[2]; c.threads=2; c.limit_ms=2550;
    if (c.mode!="multi" && c.mode!="robust") throw std::invalid_argument("unknown arm");
    c.executable=(std::filesystem::canonical(argv[0]).parent_path()/"hu").string();
    auto seed=Json::parse(argv[3]);
    if (!seed.is_number_unsigned()) throw std::invalid_argument("invalid seed");
    Rng rng(seed.get<uint64_t>());
    Controller player(c);
    player.warmup();
    uint64_t last=0;
    for (std::string line;std::getline(std::cin,line);) {
        try {
            if (line.size()>65536) throw std::invalid_argument("oversized request");
            const auto q=Json::parse(line);
            if (q.size()!=5 || q.at("button")!=0 || !q.at("hand_id").is_number_unsigned() ||
                !q.at("actions").is_array() || q.at("actions").size()>256)
                throw std::invalid_argument("bad public fields");
            auto id=q.at("hand_id").get<uint64_t>();
            if (!id || id<last) throw std::invalid_argument("out of order");
            State s=State::start(0,20000);
            const auto board=parse_cards(q.at("board").get<std::string>());
            for (const auto& t:q.at("actions")) advance(s,parse_action(t.get<std::string>()),board);
            s.reveal(board);
            auto h=parse_cards(q.at("hand").get<std::string>());
            if (h.size()!=2) throw std::invalid_argument("expected two cards");
            if (last!=id) {player.new_hand();last=id;}
            auto d=player.choose(s,{h[0],h[1]},rng).json();
            d["initial"]=s.initial;
            d["actor"]=s.actor;
            d["street"]=s.street;
            d["pot"]=s.pot();
            d["stack"]=s.stack;
            d["multi_used"]=d.value("multi_used",false) && d.at("source")=="experimental_dcfr";
            d["approximate"]=d.value("approximate",false);
            std::cout<<d.dump()<<std::endl;
        } catch(const std::exception& e) {
            std::cout<<Json{{"error",e.what()}}.dump()<<std::endl;
        }
    }
} catch (const std::exception& e) {std::cerr<<e.what()<<'\n';return 1;}
