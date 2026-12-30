// Out-of-sample diagnostic: does a shorter or variable memory improve
// action likelihood after a change? The hidden holding is a conditioning
// variable for this scoring task. It never reaches the public filter.
#include "wpk9_drift/filter.hpp"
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

Probs label(const Menu& m,Action a){
    Probs out{};
    if(a.kind!=Kind::Raise){out[a.kind==Kind::Fold?fold:0]=1;return out;}
    int prev=0;
    auto val=[&](int to){return std::log(double(to-m.price)/m.pot+.1);};
    for(int j=1;j<actions;++j)if(m.ok[j]){
        if(m.move[j].to>=a.to){
            if(prev){
                const double l=val(m.move[prev].to),u=val(m.move[j].to);
                out[j]=clip((val(a.to)-l)/(u-l));out[prev]=1-out[j];
            }else out[j]=1;
            return out;
        }
        prev=j;
    }
    require(prev!=0);
    out[prev]=1;
    return out;
}
struct Judge {
    Bundle pack;
    history::Conditioning ctx;
    decltype(pack.likelihood.nets[0].a.bias) bias;
    float start;
    Judge(const std::string& model,const std::string& layer):
        pack(model),ctx(layer),bias(pack.likelihood.nets.at(0).a.bias),start(pack.opt.field){
        require(ctx.actor==pack.likelihood.digest);
    }
    double loss(const Vector& v,const Menu& m,const Probs& target,const Counter& state,int hands){
        auto& net=pack.likelihood.nets[0];
        net.a.bias=bias;
        pack.opt.field=start;
        if(hands>=10&&state.xy[0]>=7)ctx.condition(pack,state.features(),850*.001f);
        auto scores=net.eval(v);
        const auto p=predict(scores,m,0),q=predict(scores,m,1);
        double mass=pack.opt.field,out=0;
        for(int j=0;j<=fold;++j)
            out-=target[j]*std::log(std::max(1.e-14,mass*p[j]+(1.-mass)*q[j]));
        require(std::isfinite(out)&&out>=-1.e-5);
        return out;
    }
};
struct Record {
    int actions=0;
    double stable=0,fast=0,adaptive=0;
    void add(const std::array<double,3>& x){++actions;stable+=x[0];fast+=x[1];adaptive+=x[2];}
    Json json()const{
        require(actions>0);
        return {{"n",actions},{"stable",stable/actions},{"fast",fast/actions},{"adaptive",adaptive/actions}};
    }
};
Player extreme(bool high) {
    Player a{};
    a.loose=high?.34f:-.14f;
    a.stick=high?1.27f:.69f;
    a.aggression=high?.975f:.37f;
    a.size=high?1.12f:.56f;
    a.bluff=high?.37f:.02f;
    return a;
}
Json assess(Judge& judge,const std::vector<Model>& snapshots,const Json& config,int group) {
    const int seed=config.at("seed"),episodes=config.at("episodes"),length=config.at("hands");
    require(episodes%4==0&&length==160);
    std::array<Record,10> metrics{};
    const std::array<std::string,10> labels{"all","cold","steady","steadyLate","swap20","swapLater",
        "reverse20","reverseLater","change20","postflop20"};
    int refills=0;
    double currentStable=0,currentChange=0;
    for(int j=0;j<episodes;++j){
        const int mode=j%4;
        Stream rng{mix((uint64_t(seed)<<32)|uint64_t(group*10000+j))};
        const int seat=rng.index(9),button=rng.index(9);
        // At least 40 completed hands precede a change. The new regime
        // persists for >=46 hands. The filter never receives this time.
        const int change=40+rng.index(75);
        const double share=.18+rng.unit()*.64;
        Roster table;
        auto fresh=[&](){
            auto a=random_player(rng,snapshots,share);
            if(a.style==3){
                a.model=&snapshots.at(rng.index(int(snapshots.size())));
                a.temp=a.model->tuning.temperature*(.66+1.12*rng.unit());
            }
            return a;
        };
        for(auto& a:table)a=fresh();
        const bool direction=rng.index(2);
        if(mode==3)table[seat]=extreme(direction);
        // Draw a replacement before any deal so assignment timing does
        // not alter the deck address or future random streams.
        const auto replacement=mode==3?extreme(!direction):fresh();
        Filter f;
        Chips stack{};
        stack.fill(600);
        for(int h=0;h<length;++h){
            if(h==change&&mode>=2)table[seat]=replacement;
            if(h==change+10){
                const double recent=std::accumulate(f.age.begin(),f.age.begin()+14,0.);
                (mode<2?currentStable:currentChange)+=recent;
            }
            int btn=(button+h)%9;
            for(int s=0;s<9;++s){
                int need=3+(s==(btn+1)%9?3:s==(btn+2)%9?6:0);
                if(stack[s]<need){stack[s]=600;++refills;}
            }
            Start initial{stack,Seats(511),btn,3,6,3};
            Betting s(initial);
            Deal d(rng.next());
            Trace trace{};
            Counter now{};
            while(!s.done()){
                const auto a=decide(d,s,trace,table,0);
                if(s.actor==seat){
                    const auto& p=trace.path.st[s.street];
                    const Menu m(s,trace.path,0);
                    const auto target=label(m,a);
                    const auto x=features(s,trace.path,d.cards(s),m,0);
                    std::array<double,3> nll{};
                    int i=0;
                    for(const auto* record:{&f.stable,&f.fast,&f.adaptive})
                        nll[i++]=judge.loss(x,m,target,*record,h);
                    metrics[0].add(nll);
                    if(h<10)metrics[1].add(nll);
                    else if(mode<2){
                        metrics[2].add(nll);
                        if(h>=100)metrics[3].add(nll);
                    }else if(h>=change){
                        int after=h-change;
                        metrics[(mode==2?4:6)+(after>=20)].add(nll);
                        if(after<20){
                            metrics[8].add(nll);
                            if(s.street)metrics[9].add(nll);
                        }
                    }
                    const bool raise=a.kind==Kind::Raise;
                    now.record(s.street,!trace.per_seat[seat],!p.raises&&!p.flats,p.raises,!m.call,
                        raise,raise||a.kind==Kind::Call,a.kind==Kind::Fold,raise?double(a.to-m.price)/m.pot:0.);
                }
                trace.act(s,a);
            }
            stack=settle(s,btn,6,rules(0),d.rank).next_stack;
            f.commit(now);
        }
    }
    Json out={{"id",group},{"topups",refills},{"stableShort",currentStable*2/episodes},
        {"changedShort",currentChange*2/episodes}};
    for(int i=0;i<10;++i)out["metrics"][labels[i]]=metrics[i].json();
    return out;
}
}
int main(int argc,char** argv)try{
    require(argc==2);
    const auto c=Json::parse(std::ifstream(argv[1]));
    Judge j(c.at("model"),c.at("layer"));
    const int n=c.at("groups");
    require(c.at("cap")==limit&&c.at("hazard")==hazard&&n>=2&&n<=100&&
            c.at("episodes")>=16&&c.at("episodes")<10000);
    std::vector<Model> pool;
    for(const auto& name:c.at("policies"))pool.emplace_back(name.get<std::string>());
    for(int k=0;k<n;++k)std::cout<<assess(j,pool,c,k).dump()<<std::endl;
}catch(const std::exception& x){std::cerr<<x.what()<<'\n';return 1;}
