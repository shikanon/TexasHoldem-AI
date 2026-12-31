#pragma once
// V3: postflop multiway continuation uncertainty under the field solver's
// existing deal and time budget. Historical ranges use V2 unchanged. Only
// responses AFTER the hero's candidate move receive a scenario tilt.
#include "wpk9_fusion/protect.hpp"

namespace wpk2::context {
struct Trace {
    int worlds=0;  // common sampled deals, not multiplied by root moves
    int replies=0,raises=0,reraises=0; // simulated opponent actions over all moves
    double penalty=0; // maximum stress deduction, in units of Menu::scale
    double elapsed_ms=0; // secondary solve only, excluding anchor search
};
using Scenarios=std::array<double,4>; // nominal, fold, check/call, raise
inline int group(int move){return move==fold?1:move==0?2:3;}

// Sample one continuation per candidate and world. The hypothesis is fixed
// for the whole world. Track the relative likelihood under ALL hypotheses
// along the sampled path so they can be compared on the same runouts.
struct Ratios {
    Scenarios rel{1,1,1,1};
    int draw(Probs p,double u,int scenario,double trust){
        if(!(trust>=0&&trust<=1)||scenario<0||scenario>=4)
            throw std::invalid_argument("invalid response hypothesis");
        if(trust==1)return choose(p,u);
        const double tilt=1-trust;
        Scenarios mass{};
        for(int k=0;k<=fold;++k)mass[group(k)]+=p[k];
        const double total=mass[1]+mass[2]+mass[3];
        auto factor=[&](int j,int k){
            return (1+(group(k)==j?tilt:0))/(1+tilt*mass[j]/total);
        };
        // Multiplying the mass of a class preserves the distribution of
        // sizes within the class, as well as impossible actions and checks.
        if(scenario)for(int k=0;k<=fold;++k)p[k]=float(p[k]*factor(scenario,k));
        int move=choose(p,u);
        for(int j=1;j<4;++j)rel[j]*=factor(j,move);
        // Common rescaling cancels in the balance weights.
        const double high=*std::max_element(rel.begin(),rel.end());
        for(double& z:rel)z/=high;
        return move;
    }
    Scenarios balance(int samples)const{
        // q = sum_j share[j] p_j. Actual stratum sizes also cover budgets
        // not divisible by four. p_j/q is bounded by 1/share[j].
        double sum=0;
        for(int j=0;j<4;++j)sum+=rel[j]*((samples+3-j)/4);
        auto out=rel;
        for(double& x:out)x*=samples/sum;
        return out;
    }
};

struct Outcome {
    double net=0;
    Scenarios weights{1,1,1,1};
};
inline Outcome rollout(look::World& w,const look::Bundle& base,const field::Opponents& at,
        const Betting& root,Path path,Action first,const fusion::Strength& trust,
        int scenario,int samples,Trace& trace){
    auto s=root;
    const int hero=root.actor;
    auto step=[&](Action a){path.add(s,a);s.act(s.actor,a);};
    step(first);
    Ratios ratios;
    std::array<std::array<int,9>,4> order{};
    while(!s.done()&&s.live[hero]){
        const int a=s.actor;
        auto& j=order[s.street][a];
        if(j>=1024)throw std::runtime_error("simulation action limit");
        // Same address as field::play. A response consumes neither another
        // branch's draws nor an unseen future actor's observed actions.
        const double u=look::unit(w.key+uint64_t(s.street*9+position(a,s.button()))*1024+j++);
        if(a==hero){
            Advice future(base.value,s,path,w.hand[a],w.board[s.street],0);
            step(future.menu.move[choose(future.prob,u)]);
        }else{
            Menu m(s,path,0);
            const auto x=features(s,path,w.view(s.street,a),m,0);
            auto p=look::predict(at.at(a)->likelihood.nets[0].eval(x),m,w.family[a]);
            int k=ratios.draw(p,u,scenario,trust[a]);
            ++trace.replies;
            if(m.move[k].kind==Kind::Raise){
                ++trace.raises;
                trace.reraises+=path.st[s.street].raises>0;
            }
            step(m.move[k]);
        }
    }
    const double net=s.live[hero]?
        settle(s,root.button(),6,rules(0),w.rank).net[hero]+root.paid[hero]:
        root.paid[hero]-s.paid[hero];
    return {net,ratios.balance(samples)};
}

struct Stress {
    Scenarios sum{},square{};
    void add(const Outcome& x,const Outcome& mode){
        for(int j=0;j<4;++j){
            const double gap=x.net*(1-x.weights[j])-mode.net*(1-mode.weights[j]);
            sum[j]+=gap;
            square[j]+=gap*gap;
        }
    }
    double deduction(double n)const{
        // Shrink noisy paired differences. This is a decision heuristic,
        // not a confidence interval or an exploitability bound.
        double worst=0;
        for(int j=0;j<4;++j){
            double var=std::max(0.,square[j]-sum[j]*sum[j]/n)/(n*(n-1));
            worst=std::max(worst,sum[j]/n-std::sqrt(var));
        }
        return .25*worst;
    }
};

inline look::Study solve(const look::Bundle& base,const field::Table& table,
        const Betting& s,const Path& p,const look::History& history,Hand hole,
        const Board& board,int limit,look::Deadline timer,Advice& decision,
        const fusion::Strength& trust,Trace* output=nullptr){
    using namespace look;
    if(output)*output={};
    if(!s.street||s.live.count()<3)
        return field::solve(base,table,s,p,history,hole,board,limit,timer,decision);
    Trace trace;
    const auto start=Clock::now();
    Study r;
    const auto& cfg=base.opt;
    const auto& m=decision.menu;
    const float weight=field::strength(cfg,s,p,decision);
    if(!weight)return r;
    const int mode=argmax(m,decision.scores);
    r.attempted=true;
    auto finish=[&](bool limited){
        r.limited=limited;
        trace.worlds=r.samples;
        trace.elapsed_ms=std::chrono::duration<double,std::milli>(Clock::now()-start).count();
        if(output)*output=trace;
        return r;
    };
    const int target=std::min(limit,int(cfg.samples));
    if(target<16||timer.expired())return finish(true);
    Deck deck(hole,board);
    const auto streets=public_prefixes(board);
    std::vector<Range> ranges;
    ranges.reserve(s.live.count()-1);
    for(int i=1;i<9;++i){
        int seat=(s.actor+i)%9;
        if(!s.live[seat])continue;
        auto& range=ranges.emplace_back();
        if(!range.infer(seat,*table.bySeat[seat],deck,history,streets,0,timer))return finish(true);
        r.field.push_back(range.field);
        r.effective.push_back(range.effective);
    }
    Draws draws{0xfb18991ba55eull};
    std::array<double,6> total{},down{},square{},penalty{};
    std::array<Stress,6> stress{};
    for(int sample=0;sample<target;++sample){
        if(!(sample&7)&&timer.expired())return finish(true);
        World w;
        if(!w.sample(s.actor,hole,board,deck,ranges,draws,r))return finish(true);
        std::array<Outcome,6> values{};
        for(int k=0;k<actions;++k)if(m.ok[k]){
            values[k]=rollout(w,base,table.bySeat,s,p,m.move[k],trust,sample%4,target,trace);
            values[k].net/=m.scale;
        }
        for(int k=0;k<=fold;++k)if(m.ok[k]){
            auto& x=values[k];
            double diff=x.net-values[mode].net;
            total[k]+=x.net;
            down[k]+=std::max(0.,-x.net);
            square[k]+=diff*diff;
            stress[k].add(x,values[mode]);
        }
        ++r.samples;
    }
    if(timer.expired())return finish(true);
    const double n=r.samples;
    r.fraction=weight*n/(n+cfg.prior_samples);
    for(int k=0;k<=fold;++k)if(m.ok[k]){
        const double d=total[k]-total[mode];
        r.mean[k]=total[k]/n;
        r.loss[k]=down[k]/n;
        r.error[k]=std::sqrt(std::max(0.,square[k]-d*d/n)/(n*(n-1)));
        penalty[k]=stress[k].deduction(n);
        trace.penalty=std::max(trace.penalty,penalty[k]);
    }
    for(int k=0;k<actions;++k)if(m.ok[k]){
        const float ev=r.mean[k]-cfg.risk*r.loss[k]-cfg.uncertainty*(r.error[k]-r.error[fold]);
        // Keep fold exactly at zero, including when it is not the root mode.
        const float robust=ev-float(penalty[k]-penalty[fold]);
        decision.scores[k]=std::lerp(decision.scores[k],robust,r.fraction);
    }
    decision.prob=distribution(m,decision.scores,cfg.temperature);
    r.accepted=true;
    r.changed=argmax(m,decision.scores)!=mode;
    return finish(false);
}
} // namespace wpk2::context
