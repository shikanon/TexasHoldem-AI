#include "abstraction.hpp"
#include "hu/decision.hpp"
#include <filesystem>
#include <iostream>
#include <unordered_map>
#include <set>
using namespace independent;
using hu::Json;
struct Row { int visits; std::vector<double> p; };
int number(const Json& q) {
    check(q.is_number_integer()&&q>=0&&q<=INT_MAX,"integer required");
    return q.get<int>();
}
struct Model {
    Bins bins;
    int iterations;
    bool wide;
    std::unordered_map<int,Row> table;
    Model(const std::filesystem::path& file) {
        std::ifstream stream(file);
        check(stream.good(),"missing model");
        Json model=Json::parse(stream);
        check(model.at("algorithm")=="OpenSpiel ExternalSamplingSolver SIMPLE","wrong model family");
        wide=model.value("tree","narrow")=="wide-v1";
        check(wide||!model.contains("tree"),"unknown tree");
        bins=model.at("pre").get<Bins>();
        for(int x:bins)check(x>=0&&x<=(wide?14:10),"invalid bin");
        iterations=number(model.at("iterations"));
        for(auto [k,v]:model.at("table").items()){
            int key=std::stoi(k);
            auto p=v.at(1).get<std::vector<double>>();
            int visits=number(v.at(0));
            check(visits>0 && p.size()>=1 && p.size()<=(wide?5:3) && std::abs(std::accumulate(p.begin(),p.end(),0.)-1.)<1e-8,"bad probabilities");
            for(double x:p)check(x>=0 && x<=1,"bad probability");
            check(table.emplace(key,Row{visits,p}).second,"duplicate key");
        }
        check(int(table.size())==number(model.at("rows"))&&!table.empty(),"empty or truncated model");
    }
    Json choose(const Json& q) const {
        check(q.is_object()&&q.size()==16+q.count("continuation")+q.count("request_id"),"unexpected fields");
        check(q.at("op")=="decide"&&(q.at("profile")=="wpk9-each-1sb"||q.at("profile")=="wpk9-each-1bb")&&
              (q.at("mode")=="flop_only"||q.at("mode")=="every_hand"||q.at("mode")=="fixed100")&&q.at("rounding")=="floor"&&q.at("allocation")=="proportional"&&
              number(q.at("sb"))==3&&number(q.at("bb"))==6,"unsupported room");
        check(number(q.at("budget_ms"))>0&&number(q.at("iterations"))>0,"missing request limits");
        if(q.contains("continuation"))check(q.at("continuation").is_string(),"invalid mode");
        const auto& stack=q.at("stack");
        check(stack.is_array()&&stack.size()==9,"nine seats required");
        Start start{{},{},number(q.at("button")),3,6,q.at("profile")=="wpk9-each-1sb"?3:6};
        start.dealt.set();
        for(int i=0;i<9;++i)start.stack[i]=number(stack[i]);
        Betting b(start);
        int raises=0;
        const auto& events=q.at("actions");
        check(events.is_array()&&events.size()<=2048,"bad timeline");
        for(const auto& e:events){
            check(e.is_array()&&e.size()==2&&!b.done()&&number(e[0])==b.actor,"wrong actor");
            advance(b,raises,hu::parse_action(e[1].get<std::string>()));
        }
        check(!b.done()&&number(q.at("seat"))==b.actor,"not this seat's turn");
        const auto board=hu::parse_cards(q.at("board").get<std::string>());
        const auto cards=hu::parse_cards(q.at("hole").get<std::string>());
        check(int(board.size())==(b.street?b.street+2:0)&&cards.size()==2,"unexpected cards");
        std::set<int> unique(board.begin(),board.end());
        unique.insert(cards.begin(),cards.end());
        check(unique.size()==board.size()+2,"duplicate card");
        const int strength=bucket({cards[0],cards[1]},board,bins,wide);
        const auto key=info(b,raises,strength,wide);
        auto it=table.find(key);
        const bool seen=it!=table.end();
        auto codes=options(b,raises,wide);
        std::vector<std::string> actions;
        for(int move:codes)actions.push_back(hu::token(action(b,move,wide)));
        std::vector<double> prob;
        if(seen)prob=it->second.p;
        else {
            // Missing rows: deterministic check or price-sensitive call/fold.
            int threshold=3LL*b.call()<b.pot?(wide?7:5):(wide?11:8);
            int target=b.call()&&strength<threshold ? 0:1;
            for(int c:codes)prob.push_back(c==target?1.:0.);
        }
        check(prob.size()==actions.size(),"abstract menu mismatch");
        const double u=number(q.at("seed"))/2147483648.;
        double acc=0;
        auto token=actions.back();
        for(std::size_t j=0;j<actions.size();++j)if((acc+=prob[j])>u){token=actions[j];break;}
        Json r={{"method","open_spiel_mccfr9"},{"actor",b.actor},{"call",b.call()},{"pot",b.pot},
                {"action",token},{"actions",actions},{"prob",prob},{"seen",seen},
                {"fallback",seen?Json(nullptr):Json("unseen")},{"average_updates",seen?it->second.visits:0},
                {"tree",wide?"wide-v1":"narrow"},{"training_iterations",iterations},{"infoset",key}};
        if(b.can_raise())r["raise_to"]={b.min_to(),b.max_to()};
        if(q.contains("request_id"))r["request_id"]=number(q.at("request_id"));
        return r;
    }
};
int main(int argc,char** argv) {
    try {
        const std::filesystem::path program(argv[0]);
        const auto data=std::filesystem::canonical(program).parent_path()/"../../tools/wpk9_external/data";
        const auto path=argc>1?std::filesystem::path(argv[1]):data/(program.filename()=="cfr_wide"?"wide.json":"narrow.json");
        const Model model(path);
        std::ios::sync_with_stdio(false);
        std::cin.tie(nullptr);
        std::array<char,262146> buf{};
        while(std::cin.getline(buf.data(),buf.size())){
            try {
                check(std::cin.gcount()<=262145,"request too large");
                std::set<std::string> fields;
                const Json query=Json::parse(buf.data(),[&](int depth,Json::parse_event_t kind,Json& x){
                    check(depth<=4,"nested payload");
                    if(kind==Json::parse_event_t::key)check(depth==1&&fields.insert(x.get<std::string>()).second,"duplicate field");
                    return true;
                });
                std::cout<<model.choose(query).dump()<<std::endl;
            } catch(const std::exception&) {
                std::cout<<"{\"error\":\"invalid decision request\"}"<<std::endl;
            }
        }
    } catch(const std::exception& e) {
        std::cerr<<e.what()<<std::endl;
        return 1;
    }
}
