// Extract eligible river starts in deal order from a verified frozen HU100
// self-play log. Each deal contributes at most one public history. Do not
// inspect any decisions on the river, net outcomes or private cards.
#include "hu/decision.hpp"
#include "hu/range.hpp"
#include "hu/river.hpp"
#include <fstream>
#include <iostream>
#include <map>
using namespace hu;

int main(int argc,char** argv) try {
    if(argc!=3) throw std::invalid_argument("expected ARENA_LOG MODEL");
    std::ifstream f(argv[1]);
    Json h; f>>h;
    const auto seed=std::stoull(h.at("seed").get<std::string>());
    if(h.at("mode")!="base" || h.at("opponent")!="river" || h.at("deals")!=1024 ||
       h.at("offset")!=0 || h.at("rules")!="HU100-50-100-0-0-v1" ||
       h.at("opponent_sha256")!=h.at("model_sha256"))
        throw std::invalid_argument("wrong cohort");

    std::vector<std::pair<int,State>> selected;
    int eligible=0;
    for(int i=0;i<1024;++i) {
        Json row; f>>row;
        const auto& first=row.at("new").at(0);
        if(row.at("index")!=i || first.at("seat")!=0) throw std::invalid_argument("wrong seat or order");
        Board board=Deal::from_seed(derive(derive(seed,i),0)).board;
        State s;
        for(const auto& t:first.at("actions")) {
            if(s.terminal || s.street==3) break;
            advance(s,parse_action(t.get<std::string>()),board);
        }
        if(s.terminal || s.street!=3 || !s.stack[0] || !s.stack[1]) continue;
        if(s.actor!=1 || s.bet[0] || s.bet[1]) throw std::logic_error("not a live river root");
        if(++eligible<=96) selected.emplace_back(i,s);
    }
    if(selected.size()!=96) throw std::runtime_error("insufficient live river starts");
    if (std::string_view(argv[2])=="--public-only") {
        // The paired auditor can reuse the same prefix tables to compute
        // these ranges and both continuations, without another inference pass.
        Json rows=Json::array();
        for (const auto& [index,root]:selected) {
            auto row=encode(root);
            row["id"]="deal-"+std::to_string(index);
            row["native_reach"]=true;
            rows.push_back(std::move(row));
        }
        std::cout<<Json{{"eligible",eligible},{"selected",rows}}.dump()<<'\n';
        return 0;
    }
    River net(argv[2],2);
    std::map<std::string,PolicyTable> preflop;
    Json rows=Json::array();
    for(auto& [i,state]:selected) {
        State s;
        Ranges r;
        for(auto& v:r) v.fill(1.);
        for(auto& event:state.history) {
            auto update=[&](const PolicyTable& policy) {
                if(condition(r[s.actor],s,policy,event.action))
                    throw std::runtime_error("non-native action in self-play");
            };
            if(s.street==0) {
                auto key=encode(s).dump();
                if(!preflop.contains(key)) preflop.emplace(key,net.predict_all(s,64));
                update(preflop.at(key));
            } else update(net.predict_all(s,64));
            advance(s,event.action,state.board);
        }
        if(s!=state) throw std::logic_error("wrong public state");
        for(auto& v:r) normalize(v,s.board);
        auto q=encode(s);
        q["id"]="deal-"+std::to_string(i);
        q["ranges"]=r;
        rows.push_back(q);
        if(rows.size()%6==0) std::cerr<<"public ranges "<<rows.size()<<"/96\n";
    }
    std::cout<<Json{{"eligible",eligible},{"selected",rows}}.dump()<<'\n';
} catch(const std::exception& e) { std::cerr<<e.what()<<'\n'; return 1; }
