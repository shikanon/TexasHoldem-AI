// Evaluation only. Sample future public decisions independently of their
// outcomes. Read the opposing hand only after construction of the posterior.
#include "wpk9_history/style.hpp"
#include "wpk9_v2/belief.hpp"
#include "wpk9_v2/simulation.hpp"
#include <nlohmann/json.hpp>
#include <iostream>
namespace {
using namespace wpk2;
using namespace wpk2::look;
using namespace wpk2::sim;
using Json=nlohmann::ordered_json;

void check(bool x){if(!x)throw std::runtime_error("invalid evaluation data");}
struct Version {
    Bundle model;
    history::Conditioning ctx;
    decltype(model.likelihood.nets[0].a.bias) initial;
    float prior;
    Version(const std::string& path,const std::string& layer):
        model(path),ctx(layer),initial(model.likelihood.nets.at(0).a.bias),prior(model.opt.field){
        check(std::abs(prior-.48f)<.00001f);
    }
    const Bundle& apply(const history::Style& z,bool active){
        model.opt.field=prior;
        model.likelihood.nets[0].a.bias=initial;
        if(active)ctx.condition(model,z,850*.001f);
        return model;
    }
};
struct NLL {
    double sum=0,brier=0;
    int n=0;
    void observe(double x,double y){sum+=x;brier+=y*y;++n;}
    Json json()const{check(n>0);return {{"n",n},{"nll",sum/n},{"brier",brier/n}};}
};
Json measure_actions(const std::string& file,Version& original,Version& joint){
    std::ifstream f(file,std::ios::binary);
    check(f.good());
    Start init{{},Seats(511),8,3,6,3};
    init.stack.fill(600);
    Menu m(Betting(init),Path{},0);
    std::array<float,152> row{};
    std::array<std::array<NLL,9>,4> stats{};
    std::array<std::string,9> groups{"all","heads","multi","cold","warm","pre","flop","turn","river"};
    std::array<std::string,4> modes{"static","history","jointStatic","joint"};
    while(f.read(reinterpret_cast<char*>(row.data()),sizeof(row))){
        Vector x{};
        history::Style z{};
        std::copy_n(row.data(),112,x.begin());
        std::copy_n(row.data()+128,24,z.begin());
        for(int i=0;i<=fold;++i)m.ok[i]=row.at(118+i)>0;
        const int street=int(row[125]);
        check(street>=0&&street<4&&row[127]>=2&&row[127]<=9&&m.ok[0]);
        const bool active=row[126]>=10&&z[1]>=.35f;
        for(int j=0;j<4;++j){
            const auto& b=(j>=2?joint:original).apply(z,active&&(j%2==1));
            const auto y=b.likelihood.nets[0].eval(x);
            const auto p=predict(y,m,0),q=predict(y,m,1);
            double nll=0,w=b.opt.field;
            for(int i=0;i<=fold;++i)
                nll-=row.at(112+i)*std::log(std::max(1.e-14,w*p[i]+(1-w)*q[i]));
            check(nll>=-1.e-5&&std::isfinite(nll));
            for(int g:{0,row[127]==2?1:2,active?4:3,street+5})stats[j][g].observe(nll,w-(1-row[124]));
        }
    }
    check(f.eof()&&!f.gcount());
    Json out;
    for(int k=0;k<4;++k)for(int i=0;i<9;++i)out[modes[k]][groups[i]]=stats[k][i].json();
    return out;
}

struct Coverage {
    double bits=0,top=0,region=0;
    int n=0;
    void observe(const Range& r,Hand truth){
        auto t=std::find_if(r.combos.begin(),r.combos.end(),
                            [&](const Combo& h){return h.bits==mask(truth);});
        check(t!=r.combos.end()&&t->weight>0);
        double greater=0,eq=0;
        int above=0,ties=0;
        for(const auto& c:r.combos){
            if(c.weight>t->weight){greater+=c.weight;++above;}
            if(c.weight==t->weight){eq+=c.weight;++ties;}
        }
        bits+=std::log2(t->weight*r.combos.size());
        top+=std::clamp((.10*r.combos.size()-above)/ties,0.,1.);
        region+=std::clamp((.50-greater)/eq,0.,1.);
        ++n;
    }
    Json json()const{
        check(n>0);
        return {{"n",n},{"bits",bits/n},{"top10",top/n},{"coverage50",region/n}};
    }
};
Json ranges(const Json& cfg,Version& prev,Version& joint){
    const int per=cfg.at("per_street"),seed=cfg.at("seed"),hands=cfg.at("episode_hands");
    std::vector<Model> policies;
    for(const auto& path:cfg.at("models"))policies.emplace_back(path.get<std::string>());
    check(seed>0&&per>0&&per<=5000&&hands>=50&&hands<=300&&!policies.empty());
    const int group=cfg.at("group");
    check(group>=1&&per%group==0);
    Json result;
    int sampled=0,shifted=0;
    for(int street=0;street<4;++street){
        Json report=Json::array();
        for(int i=0;i<per/group;++i){
            std::array<Coverage,3> score{};
            int seen=0,heads=0,moved=0,index=0;
            while(seen<group){
                check(++index<=group*10);
                ++sampled;
                // Three separate substream components keep groups independent.
                Stream rng{mix((uint64_t(seed)<<32)^uint64_t(street*100000000+i*10000+index))};
                const int startButton=rng.index(9);
                const double share=.20+.65*rng.unit();
                Roster seats;
                auto newplayer=[&](){
                    auto a=random_player(rng,policies,share);
                    if(a.style==3){
                        a.model=&policies.at(rng.index(int(policies.size())));
                        a.temp=a.model->tuning.temperature*(.7+rng.unit());
                    }
                    return a;
                };
                for(auto& p:seats)p=newplayer();
                std::array<history::Counter,9> previous{};
                const int begin=10+rng.index(hands/2);
                const bool changes=bool(rng.index(2));
                bool captured=false;
                for(int h=0;h<hands&&!captured;++h){
                    if(changes&&h==begin-3)for(auto& p:seats)if(rng.index(2)){p=newplayer();++shifted;}
                    Start init{{},Seats(511),(startButton+h)%9,3,6,3};
                    for(auto& stack:init.stack)stack=rng.index(3)?600:120+rng.index(1080);
                    Betting s(init);
                    Deal d(rng.next());
                    Trace t;
                    History hist;
                    std::array<history::Counter,9> now{};
                    while(!s.done()){
                        const int hero=s.actor;
                        if(h>=begin&&s.street==street&&s.live.count()<=6){
                            int other=-1;
                            for(auto it=hist.rbegin();it!=hist.rend();++it){
                                const int a=it->state.actor;
                                if(a!=hero&&s.live[a]&&it->move.kind!=Kind::Check&&previous[a].xy[0]>=7){
                                    other=a;break;
                                }
                            }
                            if(other>=0){
                                const auto visible=public_prefixes(d.board[street]);
                                const Deck deck(d.hole[hero],d.board[street]);
                                const auto obs=previous[other].features();
                                for(int m=0;m<3;++m){
                                    const auto& pack=(m==2?joint:prev).apply(obs,m>0);
                                    Range posterior;
                                    check(posterior.infer(other,pack,deck,hist,visible,0,
                                          {Clock::time_point::max()}));
                                    score[m].observe(posterior,d.hole[other]);
                                }
                                moved+=changes;
                                heads+=s.live.count()==2;
                                captured=true;
                                ++seen;
                                break;
                            }
                        }
                        const Action action=decide(d,s,t,seats,0);
                        const auto& path=t.path.st[s.street];
                        Menu m(s,t.path,0);
                        const bool raise=action.kind==Kind::Raise;
                        now[hero].record(s.street,!t.per_seat[hero],!path.raises&&!path.flats,path.raises,
                            !m.call,raise,raise||action.kind==Kind::Call,action.kind==Kind::Fold,
                            raise?double(action.to-m.price)/m.pot:0.);
                        hist.push_back({s,t.path,action});
                        t.act(s,action);
                    }
                    for(int a=0;a<9;++a)previous[a].commit(now[a]);
                }
            }
            report.push_back({{"n",seen},{"episodes",index},{"shift",moved},{"heads",heads},
              {"static",score[0].json()},{"history",score[1].json()},{"joint",score[2].json()}});
            std::cerr<<"street "<<street<<" "<<seen*(i+1)<<"/"<<per<<'\n';
        }
        result["street"].push_back(report);
    }
    result["episodes"]=sampled;
    result["seatChanges"]=shifted;
    return result;
}
}
int main(int argc,char** argv)try{
    check(argc==7);
    Version old(argv[2],argv[3]),next(argv[4],argv[5]);
    check(old.model.value.digest==next.model.value.digest);
    std::string op=argv[1];
    if(op=="range")std::cout<<ranges(Json::parse(std::ifstream(argv[6])),old,next).dump()<<'\n';
    else if(op=="actions")std::cout<<measure_actions(argv[6],old,next).dump()<<'\n';
    else throw std::runtime_error("unknown audit");
}catch(const std::exception& e){std::cerr<<e.what()<<'\n';return 1;}
