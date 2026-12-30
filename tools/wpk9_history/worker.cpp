// Optional conditioning of an existing, immutable nine-player search.
// Only one remaining opponent is supported. The pre-hand counts change
// their likelihoods under each hypothetical holding, never the hero's EV net.
#include "wpk9_history/style.hpp"
#include "wpk9_v2/resolve.hpp"
#include "hu/decision.hpp"
#include <cstdlib>
#include <iostream>
#include <set>

namespace {
using namespace wpk2;
using namespace wpk2::history;
using hu::Json;
void check(bool ok){if(!ok)throw std::runtime_error("invalid public history input");}
int num(const Json& v){
    check(v.is_number_integer()&&v>=0&&v<=2147483647);
    return v.get<int>();
}
Json decide(const look::Bundle& original,const Conditioning& layer,const Json& q){
    const auto start=look::Clock::now();
    check(q.size()==20&&q.at("op")=="duel"&&num(q.at("sb"))==3&&num(q.at("bb"))==6&&
        q.at("profile")=="wpk9-each-1sb"&&q.at("rounding")=="floor"&&
        q.at("mode")=="flop_only"&&q.at("allocation")=="proportional");
    int n=num(q.at("iterations")),budget=num(q.at("budget_ms")),seed=num(q.at("seed"));
    int opponent=num(q.at("opponent")),scale=num(q.at("weight"));
    check(n&&n<=1000000&&budget&&budget<=2400&&scale<=1000&&opponent<9);
    const auto& raw=q.at("counts");
    Counter c;
    check(raw.is_array()&&raw.size()==c.xy.size());
    for(size_t j=0;j<raw.size();++j)c.xy[j]=raw.at(j).get<double>();
    look::Bundle pack=original;
    layer.condition(pack,c.features(),scale*.001f);
    const auto& chips=q.at("stack");
    check(chips.is_array()&&chips.size()==9);
    Start init{{},Seats(511),num(q.at("button")),3,6,3};
    for(int i=0;i<9;++i)init.stack[i]=num(chips.at(i));
    Betting s(init);
    look::History frames;
    Path path;
    const auto& actions=q.at("actions");
    check(actions.is_array()&&actions.size()<=2048);
    for(const auto& e:actions){
        check(!s.done()&&e.is_array()&&e.size()==2&&num(e.at(0))==s.actor);
        auto a=hu::parse_action(e.at(1).get<std::string>());
        frames.push_back({s,path,a});
        path.add(s,a);
        s.act(s.actor,a);
    }
    check(!s.done()&&s.actor==num(q.at("seat"))&&s.live.count()==2&&
          s.actor!=opponent&&s.live[opponent]);
    const auto priv=hu::parse_cards(q.at("hole").get<std::string>());
    const auto b=hu::parse_cards(q.at("board").get<std::string>());
    check(priv.size()==2&&int(b.size())==(s.street?s.street+2:0));
    std::bitset<52> seen;
    for(const auto* v:{&b,&priv})for(int x:*v){check(!seen[x]);seen.set(x);}
    Hand h{priv[0],priv[1]};
    Advice advice(pack.value,s,path,h,b,0);
    auto result=look::polish(pack,s,path,frames,h,b,0,n,{start+std::chrono::milliseconds(budget)},advice);
    auto j=choose(advice.prob,seed*0x1p-31);
    Json moves=Json::array(),freq=Json::array();
    for(int k=0;k<=fold;++k)if(advice.menu.ok[k]){
        moves.push_back(hu::token(advice.menu.move[k]));
        freq.push_back(advice.prob[k]);
    }
    return {{"request_id",num(q.at("request_id"))},{"actor",s.actor},{"call",s.call()},{"pot",s.pot},
        {"opponent",opponent},{"actions",moves},{"prob",freq},{"action",hu::token(advice.menu.move[j])},
        {"accepted",result.accepted},{"limited",result.limited},{"field",pack.opt.field},
        {"samples",result.samples}};
}

// Export test. Check the exact C++ masked softmax and family mixture on the
// untouched last training shard. No card data is needed in this pathway.
Json audit(const std::string& bundle,const std::string& file,const std::string& test,float prior){
    look::Bundle b(bundle);
    Conditioning ctx(file);
    const auto original=b.likelihood.nets[0].a.bias;
    std::ifstream f(test,std::ios::binary);
    check(f.good());
    std::array<float,152> row;
    int n=0,duels=0;
    Start init{{},Seats(511),8,3,6,3};
    init.stack.fill(600);
    Menu m(Betting(init),Path{},0);
    double nll=0,heads=0,br=0;
    while(f.read(reinterpret_cast<char*>(&row),sizeof(row))){
        Style history{};
        std::copy_n(row.data()+128,24,history.begin());
        b.likelihood.nets[0].a.bias=original;
        b.opt.field=prior;
        ctx.condition(b,history,1);
        Vector x;
        std::copy_n(row.data(),112,x.begin());
        auto scores=b.likelihood.nets[0].eval(x);
        for(int k=0;k<=fold;++k)m.ok[k]=row[118+k]>0;
        auto a=look::predict(scores,m,0),z=look::predict(scores,m,1);
        double v=0,w=b.opt.field;
        for(int k=0;k<=fold;++k)v-=row[112+k]*std::log(std::max(1.e-14,w*a[k]+(1-w)*z[k]));
        nll+=v;
        br+=(1-row[124]-w)*(1-row[124]-w);
        ++n;
        if(row[127]==2){heads+=v;++duels;}
    }
    check(f.eof()&&!f.gcount()&&duels>0);
    return {{"count",n},{"nll",nll/n},{"heads_up_nll",heads/duels},{"duels",duels},{"brier",br/n}};
}
}
int main(int argc,char** argv)try{
    if(argc==6&&std::string_view(argv[1])=="--audit"){
        std::cout<<audit(argv[2],argv[3],argv[4],std::stof(argv[5])).dump()<<'\n';
        return 0;
    }
    const char* file=std::getenv("WPK9_PREFLOP_FILE");
    const char* layer=std::getenv("WPK9_HISTORY_FILE");
    check(argc==1&&file&&*file&&layer&&*layer);
    const look::Bundle base(file);
    const Conditioning ctx(layer);
    for(std::string line;std::getline(std::cin,line);){
        try{
            check(line.size()<=262144);
            std::set<std::string> names;
            auto q=Json::parse(line,[&](int depth,Json::parse_event_t event,Json& key){
                check(depth<=4);
                if(event==Json::parse_event_t::key)
                    check(depth==1&&names.insert(key.get<std::string>()).second);
                return true;
            });
            std::cout<<decide(base,ctx,q).dump()<<std::endl;
        }catch(const std::exception&){std::cout<<"{\"error\":\"invalid history decision\"}"<<std::endl;}
    }
}catch(const std::exception& e){std::cerr<<e.what()<<'\n';return 1;}

