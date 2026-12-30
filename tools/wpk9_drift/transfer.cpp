// Second independent population, including an additional gradual drift
// stratum. No estimated run length uses the scheduling labels below.
#include "wpk9_drift/guard.hpp"
#include "wpk9_v2/simulation.hpp"
#include "wpk9_v2/belief.hpp"
#include <nlohmann/json.hpp>
#include <iostream>
namespace {
using namespace wpk2;
using namespace wpk2::look;
using namespace wpk2::sim;
using namespace wpk2::drift;
using Json=nlohmann::ordered_json;

struct Evaluator {
    Bundle model;
    history::Conditioning layer;
    decltype(model.likelihood.nets[0].a.bias) initial;
    float prior;
    Evaluator(const std::string& file,const std::string& offset):
        model(file),layer(offset),initial(model.likelihood.nets[0].a.bias),prior(model.opt.field){
        require(layer.actor==model.likelihood.digest);
    }
    Probs forecast(const Menu& m,const Vector& x,const Counter& data,int hands){
        auto& net=model.likelihood.nets[0];
        model.opt.field=prior;net.a.bias=initial;
        if(hands>=10&&data.xy[0]>=7)layer.condition(model,data.features(),850*.001f);
        const auto score=net.eval(x);
        const auto a=predict(score,m,0),b=predict(score,m,1);
        Probs mass{};
        for(int k=0;k<=fold;++k)mass[k]=model.opt.field*a[k]+(1.-model.opt.field)*b[k];
        return mass;
    }
};
// Neighbor interpolation on the same logarithmic size axis as the
// original training targets. Score all legal actions, including folds.
double nll(const Menu& m,Action action,const Probs& mass){
    auto loss=[&](int k){return -std::log(std::max(1.e-14,double(mass[k])));};
    if(action.kind!=Kind::Raise)return loss(action.kind==Kind::Fold?fold:0);
    std::vector<std::pair<double,int>> grid;
    auto size=[&](int to){return std::log(.1+double(to-m.price)/m.pot);};
    for(int k=1;k<actions;++k)if(m.ok[k])grid.emplace_back(size(m.move[k].to),k);
    require(!grid.empty());
    const double value=size(action.to);
    if(value<=grid.front().first)return loss(grid.front().second);
    for(size_t i=1;i<grid.size();++i)if(value<=grid[i].first){
        const auto [lo,l]=grid[i-1];
        const auto [hi,h]=grid[i];
        const double frac=(value-lo)/(hi-lo);
        return (1-frac)*loss(l)+frac*loss(h);
    }
    return loss(grid.back().second);
}
struct Comparison {
    int n=0;
    double stable=0,soft=0,guard=0;
    void add(double a,double b,double c){++n;stable+=a;soft+=b;guard+=c;}
    Json value()const{
        require(n>0);
        return {{"n",n},{"stable",stable/n},{"soft",soft/n},{"guard",guard/n}};
    }
};
Player persona(double x){
    Player p;
    p.loose=float(-.155+.50*x);
    p.aggression=float(.32+.64*x);
    p.stick=float(.66+.74*x);
    p.bluff=float(.015+.29*x);
    p.size=float(.50+.75*x);
    return p;
}
Json one(Evaluator& judge,const std::vector<Model>& models,const Json& c,int block){
    const int episodes=c.at("episodes"),hands=c.at("hands"),seed=c.at("seed");
    require(episodes%6==0&&episodes>0&&episodes<10000&&hands==192);
    int changed=0;
    std::array<Comparison,11> measures{};
    std::array<int,4> counts{},alarms{},before{},quick{},any{},all{};
    for(int ep=0;ep<episodes;++ep){
        const int group=std::max(0,ep%6-2);
        ++counts[group];
        Stream rng{mix((uint64_t(seed)<<32)+block*10000+ep)};
        const int focal=rng.index(9),button=rng.index(9);
        const int start=50+rng.index(70);
        const double share=.12+.75*rng.unit();
        auto player=[&](){
            auto p=random_player(rng,models,share);
            if(p.style==3){
                p.model=&models[rng.index(int(models.size()))];
                p.temp=p.model->tuning.temperature*(.68+rng.unit());
            }
            return p;
        };
        Roster roster;
        for(auto& m:roster)m=player();
        const auto replacement=player();
        bool reverse=rng.index(2);
        if(group>=2)roster[focal]=persona(reverse?1:0);
        Guard tracker{};
        Chips balances{};balances.fill(600);
        bool hit=false,late=false,early=false;
        for(int h=0;h<hands;++h){
            if(h==start&&group==1)roster[focal]=replacement;
            if(h>=start&&group>=2){
                const double ramp=group==2?1.:std::min(1.,(h-start+1)/40.);
                roster[focal]=persona(reverse?1-ramp:ramp);
            }
            const int btn=(button+h)%9;
            for(int i=0;i<9;++i){
                int due=3+(i==(btn+1)%9?3:i==(btn+2)%9?6:0);
                if(balances[i]<due)balances[i]=600;
            }
            Betting s(Start{balances,Seats(511),btn,3,6,3});
            Deal d(rng.next());
            Trace path{};
            Counter now{};
            while(!s.done()){
                const auto move=decide(d,s,path,roster,0);
                if(s.actor==focal){
                    const Menu m(s,path.path,0);
                    const auto x=features(s,path.path,d.cards(s),m,0);
                    const auto& f=tracker.sequence;
                    auto loss=[&](const Counter& r){return nll(m,move,judge.forecast(m,x,r,h));};
                    const double a=loss(f.stable),b=loss(f.adaptive);
                    const double z=tracker.resets?loss(tracker.counts):a;
                    if(tracker.resets)++changed;
                    auto add=[&](int j){measures[j].add(a,b,z);};
                    add(0);
                    if(h<10)add(1);
                    else if(group==0){add(2);if(h>=100)add(3);}
                    else if(h>=start){
                        const int step=h-start;
                        add(4+(group-1)*2+(step>=20));
                        if(step<20&&group<=2)add(10);
                    }
                    const auto& st=path.path.st[s.street];
                    const bool raise=move.kind==Kind::Raise;
                    now.record(s.street,!path.per_seat[focal],!st.raises&&!st.flats,st.raises,!m.call,
                      raise,raise||move.kind==Kind::Call,move.kind==Kind::Fold,raise?double(move.to-m.price)/m.pot:0.);
                }
                path.act(s,move);
            }
            balances=settle(s,btn,6,rules(0),d.rank).next_stack;
            const bool triggered=tracker.commit(now);
            if(triggered){
                ++alarms[group];
                if(h<start)early=true;
                else{
                    late=true;
                    hit|=h-start<20;
                }
            }
        }
        any[group]+=tracker.resets>0;
        quick[group]+=hit;all[group]+=late;before[group]+=early;
    }
    Json row={{"id",block},{"affected",changed},{"counts",counts},{"armed",any},
        {"alarms",alarms},{"before",before},{"within20",quick},{"after",all}};
    const std::array<std::string,11> tags{"all","cold","steady","steadyLate","swap20","swapLate",
      "reverse20","reverseLate","gradual20","gradualLate","change20"};
    for(int j=0;j<11;++j)row["metrics"][tags[j]]=measures[j].value();
    return row;
}
Json filter(const Json& data){
    Guard g;
    Json out=Json::array();
    for(auto& row:data){
        Counter a;
        a.xy=row.get<decltype(a.xy)>();
        bool reset=g.commit(a);
        out.push_back({{"reset",reset},{"counts",g.counts.xy}});
    }
    return out;
}
}
int main(int argc,char** argv)try{
    if(argc==1){std::cout<<filter(Json::parse(std::cin)).dump()<<"\n";return 0;}
    require(argc==3);
    const auto c=Json::parse(std::ifstream(argv[1])),reference=Json::parse(std::ifstream(argv[2]));
    require(c.at("hazard")==hazard&&c.at("cap")==limit&&c.at("warm")==Guard::warm&&
      c.at("high")==Guard::high&&c.at("recent")==Guard::recent&&c.at("retain")==Guard::retain);
    Evaluator judge(reference.at("model"),reference.at("layer"));
    std::vector<Model> models;
    for(const auto& file:reference.at("policies"))models.emplace_back(file.get<std::string>());
    for(int group=0;group<int(c.at("groups"));++group)
        std::cout<<one(judge,models,c,group).dump()<<std::endl;
}catch(const std::exception& x){std::cerr<<x.what()<<'\n';return 1;}
