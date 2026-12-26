// Read only the HU100 development pilot. Select every river jam faced by our
// reference in the two model matchups, without regard to hole cards or outcome.
#include "hu/decision.hpp"
#include <fstream>
#include <iostream>
using namespace hu;

int main(int argc, char** argv) try {
    if (argc!=2) throw std::invalid_argument("expected pilot/new directory");
    Json fixtures=Json::array();
    for (std::string opponent:{"river","cfr"}) {
        std::ifstream src(std::string(argv[1])+"/"+opponent+".jsonl");
        Json header;
        src>>header;
        if (header.at("mode")!="base" || header.at("opponent")!=opponent ||
            header.at("seed")!="6110936" || header.at("deals")!=2000 ||
            header.at("rules")!="HU100-50-100-0-0-v1")
            throw std::runtime_error("not the frozen pilot");
        for(int i=0;i<2000;++i) {
            Json row;
            src>>row;
            if(row.at("index")!=i) throw std::runtime_error("index mismatch");
            auto deal=Deal::from_seed(derive(derive(6110936,i),0));
            for (const auto& hand:row.at("new")) {
                State s;
                for (const auto& t:hand.at("actions")) {
                    if (s.street==3 && s.actor==hand.at("seat") && s.call()>0 && !s.stack[1-s.actor]) {
                        Json q={{"id",opponent+"-"+std::to_string(i)+"-"+std::to_string(s.actor)},
                                {"hand",cards(deal.hands[s.actor])},{"button",s.button},
                                {"board",cards(s.board)},{"actions",encode(s).at("actions")}};
                        fixtures.push_back(q);
                    }
                    advance(s,parse_action(t.get<std::string>()),deal.board);
                }
                if(!s.terminal || s.payoff(hand.at("seat"),deal.hands)!=hand.at("net"))
                    throw std::runtime_error("pilot replay mismatch");
            }
        }
    }
    if(fixtures.size()!=26) throw std::runtime_error("unexpected jam count");
    std::ifstream ranges("tests/river_audit_ranges.json");
    for (const auto& f:Json::parse(ranges)) {
        auto s=decode(f);
        if (Action jam{Kind::Raise,s.max_to()};s.legal(jam)) s.act(jam);
        // Fixed private cards for timing only. Strength audit enumerates every feasible pair.
        Hand h{card("Qh"),card("Qc")};
        for(int i=0;blocked(h,s.board);++i) h=hand_of(i);
        fixtures.push_back({{"id",f.at("id")},{"hand",cards(h)},{"button",s.button},
                            {"board",cards(s.board)},{"actions",encode(s).at("actions")}});
    }
    std::cout<<fixtures.dump(2)<<'\n';
} catch(const std::exception& e) {std::cerr<<e.what()<<'\n';return 1;}
