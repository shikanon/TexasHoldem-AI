#pragma once
// Experimental extension of the frozen deal sampler. In each simulated
// world each remaining opponent has its own likelihood network. Family and
// hole cards stay fixed throughout all continuations of that world.
#include "wpk9_history/style.hpp"
#include "wpk9_v2/resolve.hpp"
#include <optional>

namespace wpk2::field {
using namespace look;
using Records=std::array<history::Counter,9>;
using Opponents=std::array<const Bundle*,9>;

// Compute the original search gate from the public state. At a simulated
// future hero decision this lets the fast proxy model only the actions
// that would actually consult a search, without recursing into the solver.
inline float strength(const Schedule& cfg,const Betting& s,const Path& p,const Advice& a){
    const auto& m=a.menu;
    const bool closing=m.closing&&!s.can_raise();
    if(int(s.live.count())-1>int(cfg.opponents)||m.dominated||(closing&&!m.ok[fold])||
       (!closing&&(m.pot<(s.street?cfg.post_min:cfg.pre_min)||
                   (!s.street&&p.st[0].raises<cfg.pre_raises))))return 0;
    if(cfg.gate>0&&!closing){
        const int mode=argmax(m,a.scores);
        float gap=100;
        for(int k=0;k<=fold;++k)if(m.ok[k]&&k!=mode)
            gap=std::min(gap,a.scores[mode]-a.scores[k]);
        if(gap>cfg.gate)return 0;
    }
    return closing?cfg.closing:s.street?cfg.post:cfg.pre;
}
struct Continuation {
    const Model& student;
    int reached=0,changed=0;
    void apply(const Schedule& cfg,const Betting& s,const Path& path,Advice& a){
        if(!strength(cfg,s,path,a))return;
        auto x=features(s,path,a.view,a.menu,0);
        const auto scores=utility(student.eval(x),a.menu,student.tuning);
        const auto odds=distribution(a.menu,scores,student.tuning.temperature);
        ++reached;
        changed+=argmax(a.menu,odds)!=argmax(a.menu,a.prob);
        a.prob=odds;
    }
};
inline int play(World& w,const Bundle& base,const Opponents& at,
                const Betting& root,Path path,Action action,Continuation* later){
    const int hero=root.actor;
    auto s=root;
    auto step=[&](Action a){path.add(s,a);s.act(s.actor,a);};
    step(action);
    std::array<std::array<int,9>,4> order{};
    while(!s.done()&&s.live[hero]){
        const int a=s.actor;
        int& j=order[s.street][a];
        if(j>=1024)throw std::runtime_error("simulation action limit");
        double u=unit(w.key+uint64_t(s.street*9+position(a,s.button()))*1024+j++);
        if(a==hero){
            Advice r(base.value,s,path,w.hand[a],w.board[s.street],0);
            if(later)later->apply(base.opt,s,path,r);
            step(r.menu.move[choose(r.prob,u)]);
        }else{
            Menu m(s,path,0);
            auto x=features(s,path,w.view(s.street,a),m,0);
            const auto& net=at.at(a)->likelihood.nets[0];
            auto dist=predict(net.eval(x),m,w.family[a]);
            step(m.move[choose(dist,u)]);
        }
    }
    if(!s.live[hero])return root.paid[hero]-s.paid[hero];
    const auto outcome=settle(s,root.button(),6,rules(0),w.rank);
    return outcome.net[hero]+root.paid[hero];
}

struct Table {
    std::array<std::optional<Bundle>,9> models;
    Opponents bySeat{};
    int known=0;
    explicit Table(const Bundle& base){bySeat.fill(&base);}
    Table(const Betting& s,const Bundle& original,const history::Conditioning& layer,
          const Records& records,float intensity){
        for(int i=0;i<9;++i)if(s.live[i]&&i!=s.actor){
            bySeat[i]=&original;
            const auto& stats=records.at(i);
            if(stats.xy.front()<7||!intensity)continue;
            auto& model=models[i].emplace(original);
            layer.condition(model,stats.features(),intensity);
            bySeat[i]=&model;
            ++known;
        }
    }
    Table(const Table&)=delete;
    Table& operator=(const Table&)=delete;
};

// Historical and continuation pilots each change one component. Neither
// changes the original rule for blending the payoffs into the root values.
inline Study solve(const Bundle& base,const Table& table,const Betting& s,const Path& p,
                   const History& history,Hand hole,const Board& board,int limit,
                   Deadline timer,Advice& decision,Continuation* later=nullptr){
    Study r;
    const int n=int(s.live.count())-1;
    const auto& cfg=base.opt;
    const auto& menu=decision.menu;
    const bool closing=menu.closing&&!s.can_raise();
    if(n==1&&(closing||s.street==3)){
        const auto other=std::countr_zero(s.live.to_ulong()^(1ul<<s.actor));
        return polish(*table.bySeat.at(other),s,p,history,hole,board,0,limit,timer,decision);
    }
    const float weight=strength(cfg,s,p,decision);
    if(!weight)return r;
    int mode=argmax(menu,decision.scores);
    r.attempted=true;
    auto stop=[&](){r.limited=true;return r;};
    Deck deck(hole,board);
    const auto streets=public_prefixes(board);
    std::vector<Range> ranges;
    ranges.reserve(n);
    for(int i=1;i<9;++i){
        int seat=(s.actor+i)%9;
        if(!s.live[seat])continue;
        auto& a=ranges.emplace_back();
        if(!a.infer(seat,*table.bySeat[seat],deck,history,streets,0,timer))return stop();
        r.field.push_back(a.field);
        r.effective.push_back(a.effective);
    }
    const int target=std::min(limit,int(cfg.samples));
    if(target<16)return stop();
    Draws draws{0xfb18991ba55eull};
    std::array<double,6> total{},down{},square{};
    for(int sample=0;sample<target;++sample){
        if(!(sample&7)&&timer.expired())return stop();
        World w;
        if(!w.sample(s.actor,hole,board,deck,ranges,draws,r))return stop();
        std::array<double,6> net{};
        for(int k=0;k<actions;++k)if(menu.ok[k])
            net[k]=play(w,base,table.bySeat,s,p,menu.move[k],later)/double(menu.scale);
        for(int k=0;k<=fold;++k)if(menu.ok[k]){
            const double diff=net[k]-net[mode];
            total[k]+=net[k];
            down[k]+=std::max(0.,-net[k]);
            square[k]+=diff*diff;
        }
        ++r.samples;
    }
    if(timer.expired())return stop();
    double count=r.samples;
    r.fraction=weight*count/(count+cfg.prior_samples);
    for(int k=0;k<=fold;++k)if(menu.ok[k]){
        double d=total[k]-total[mode];
        r.mean[k]=total[k]/count;
        r.loss[k]=down[k]/count;
        r.error[k]=std::sqrt(std::max(0.,square[k]-d*d/count)/(count*(count-1)));
    }
    for(int k=0;k<actions;++k)if(menu.ok[k]){
        const float value=r.mean[k]-cfg.risk*r.loss[k]-cfg.uncertainty*(r.error[k]-r.error[fold]);
        decision.scores[k]=std::lerp(decision.scores[k],value,r.fraction);
    }
    decision.prob=distribution(menu,decision.scores,cfg.temperature);
    r.accepted=true;
    r.changed=argmax(menu,decision.scores)!=mode;
    return r;
}
} // namespace wpk2::field
