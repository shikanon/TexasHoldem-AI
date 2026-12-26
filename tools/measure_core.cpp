#include "hu/decision.hpp"
#include "hu/river.hpp"
#include <filesystem>
#include <iostream>

using namespace hu;

// Same public states as the JSONL caller. Parsing, validation of fixtures,
// warm-up and printing the comparison vectors are outside the timer.
int main(int argc, char** argv) try {
    if (argc!=3) throw std::invalid_argument("usage: measure_core controller|model MODEL");
    Config cfg;
    cfg.executable=std::filesystem::canonical(std::filesystem::path(argv[0]).parent_path()/"hu");
    cfg.model=argv[2];
    std::unique_ptr<Controller> ctrl;
    std::unique_ptr<River> net;
    if (std::string_view(argv[1])=="controller") {
        ctrl=std::make_unique<Controller>(cfg);
        ctrl->warmup();
    } else if (std::string_view(argv[1])=="model") net=std::make_unique<River>(cfg.model,2);
    else throw std::invalid_argument("unknown benchmark");
    std::vector<std::pair<State,Hand>> cases;
    std::string line;
    while (std::getline(std::cin,line)) {
        auto q=Json::parse(line);
        auto h=parse_cards(q.at("hand").get<std::string>());
        if (h.size()!=2) throw std::invalid_argument("bad input");
        if (h[0]>h[1]) std::swap(h[0],h[1]);
        cases.push_back({decode(q),Hand{h[0],h[1]}});
    }
    Rng rng(731);
    std::vector<double> elapsed(cases.size());
    std::vector<Decision> out(cases.size());
    for (size_t i=0;i<cases.size();++i) {
        const auto& [s,h]=cases[i];
        const auto start=now_ms();
        if (ctrl) {
            ctrl->new_hand();
            out[i]=ctrl->choose(s,h,rng);
            if (out[i].stats.at("source")!="river_v3") throw std::runtime_error("invalid model result");
        } else {
            auto d=net->predict(s,h);
            auto a=sample(d,rng);
            out[i]={a,std::move(d),{}};
        }
        elapsed[i]=now_ms()-start;
    }
    for (size_t i=0;i<cases.size();++i)
        std::cout<<Json::array({elapsed[i],token(out[i].action),encode(out[i].policy)}).dump()<<'\n';
    return 0;
} catch (const std::exception& e) {
    std::cerr<<e.what()<<'\n';
    return 1;
}
