// Offline only. Compare three *first decisions*, each followed by optimal
// play within the same public tree. We freeze both reach distributions and
// the modeled opponent. These are conditional brackets, not a full-game
// exploitability estimate or a measurement of the host's actual continuation.
#include "wpk9_river/solver.hpp"
#include "hu/decision.hpp"
#include <iostream>
#include <map>
#include <string>
using namespace wpk2;
using namespace wpk2::river;
using hu::Json;
namespace {
constexpr int count=1081;
constexpr int cycles=192;
using Matrix=std::array<Row,6>;
std::string key(Hand x){
    std::sort(x.begin(),x.end());
    return hu::cards(x);
}
Json bracket(Solver& solver){
    solver.solve(cycles);
    const auto a=solver.report(*solver.tree,0,cycles);
    return {{"lower",a.lower},{"expected",a.expected},{"upper",a.upper},
            {"modeled",a.fit},{"defense",a.defense}};
}
}
int main(int argc,char** argv)try{
    ensure(argc==2);
    Json input;
    std::cin>>input;
    ensure(input.size()==2&&input.contains("view")&&input.contains("rows"));
    auto& q=input.at("view");
    ensure(q.size()==5);
    Bundle model(argv[1]);
    Start start{q.at("stack").get<Chips>(),Seats(511),q.at("button").get<int>(),3,6,3};
    Betting s(start);
    Path path;
    History history;
    for(auto& step:q.at("actions")){
        ensure(step.size()==2&&s.actor==step[0]);
        auto v=hu::parse_action(step[1].get<std::string>());
        history.push_back({s,path,v});
        path.add(s,v);
        s.act(s.actor,v);
    }
    ensure(s.street==3&&s.live.count()==2&&s.actor==q.at("seat")&&s.can_raise());
    auto deadline=Deadline{Clock::now()+std::chrono::seconds(130)};
    Board board=hu::parse_cards(q.at("board").get<std::string>());
    Public pub(s,model,board,0,history,deadline);
    auto ref=std::make_unique<Solver>(pub,model,s,path,0,1.,deadline);
    auto& rows=input.at("rows");
    ensure(rows.size()==count&&rows.is_array());
    std::map<std::string,int> id;
    for(int i=0;i<count;++i)ensure(id.emplace(key(pub.hand[i]),i).second);
    std::map<std::string,int> slots;
    for(auto& e:ref->tree->edges)ensure(slots.emplace(hu::token(e.move),e.key).second);
    std::array<Matrix,3> all{};
    auto mass=pub.pay(pub.reach[1],{1,1,1});
    double protected_tv=0,raw_tv=0,weight=0,capped=0,total=0;
    for(auto& row:rows){
        ensure(row.is_array()&&row.size()==7);
        auto v=hu::parse_cards(row[0].get<std::string>());
        ensure(v.size()==2);
        auto code=key(Hand{v[0],v[1]});
        const int k=id.at(code);
        id.erase(code);
        double reach=mass[k]*pub.reach[0][k]/pub.pairs;
        ensure(reach>=0);
        total+=reach;
        const double f=row[5].get<double>();
        ensure(f>=0&&f<=1&&row[6].is_boolean());
        weight+=reach*f;
        if(row[6].get<bool>())capped+=reach;
        const auto& choices=row[1];
        auto todo=slots;
        for(int a=0;a<3;++a)ensure(row[a+2].size()==choices.size());
        for(size_t t=0;t<choices.size();++t){
            auto token=choices[t].get<std::string>();
            const int index=todo.at(token);
            todo.erase(token);
            for(int a=0;a<3;++a){
                const double p=row[a+2][t].get<double>();
                ensure(p>=0&&p<=1);
                all[a][index][k]=p;
            }
        }
        ensure(todo.empty()||(todo.size()==1&&todo.count("f")&&ref->tree->no_fold[k]));
        for(auto& m:all){
            double z=0;
            for(const auto& prob:m)z+=prob[k];
            ensure(std::abs(z-1)<1e-6);
            for(auto& prob:m)prob[k]/=z;
        }
        for(int a=0;a<6;++a){
            const double base=all[0][a][k],raw=all[1][a][k],blend=all[2][a][k];
            ensure(std::abs(std::lerp(base,raw,f)-blend)<1.e-6);
            raw_tv+=.5*reach*std::abs(raw-base);
            protected_tv+=.5*reach*std::abs(blend-base);
        }
    }
    ensure(id.empty()&&std::abs(total-1.)<1e-6&&raw_tv+1e-6>=protected_tv);
    Json cases=Json::object();
    for(bool pressure:{true,false}){
        auto& result=cases[pressure?"pressure":"mixture"];
        const double robust=pressure?1.:.5;
        if(!pressure)ref=std::make_unique<Solver>(pub,model,s,path,0,robust,deadline);
        result["free"]=bracket(*ref);
        int i=0;
        for(auto name:{"base","raw","protected"}){
            Solver game(pub,model,s,path,0,robust,deadline);
            game.fixed_root=true;
            for(auto& edge:game.tree->edges)edge.policy=all[i][edge.key];
            result[name]=bracket(game);
            for(auto& edge:game.tree->edges)for(int j=0;j<count;++j)
                ensure(std::abs(edge.policy[j]-all[i][edge.key][j])<1e-9);
            ensure(result[name]["lower"].get<double>()<=result["free"]["upper"].get<double>()+1e-6);
            ++i;
        }
    }
    Json out={{"hands",count},{"cycles",cycles},{"pot",s.pot},{"nodes",ref->nodes},
      {"rawTv",raw_tv},{"protectedTv",protected_tv},{"weight",weight},{"capped",capped},{"cases",cases}};
    std::cout<<out.dump()<<'\n';
}catch(...){std::cerr<<"Invalid public game or root probabilities\n";return 1;}
