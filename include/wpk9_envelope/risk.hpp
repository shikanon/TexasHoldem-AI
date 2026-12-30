#pragma once
// Keep the public hero range fixed. Compare the entire proposed strategy
// to the original defensive one against a best response for each possible
// opposing holding. This bound does not apply to other streets or trees.
#include "wpk9_balance/plan.hpp"
#include "hu/decision.hpp"
#include <numeric>

namespace wpk2::envelope {
using namespace balance;
using hu::Json;
constexpr double density=2.;
constexpr int refinements=8;
constexpr double tolerance=1.e-6;
using Order=std::array<int,river::size>;

inline double average(const Row& p,const Row& x){
    return std::inner_product(p.begin(),p.end(),x.begin(),0.);
}

// max <q,x> subject to sum q = 1, 0 <= q_i <= cap * p_i.
// Starting from the highest losses use up to cap times the reference
// mass. Moving any remaining mass to a larger available x cannot hurt.
inline double maximum(const Row& p,const Row& x,const Order& descending,double cap){
    ensure(cap>=1.&&std::isfinite(cap));
    double left=1.,z=0.;
    for(int i:descending){
        double take=std::min(left,cap*p[i]);
        z+=take*x[i];
        left-=take;
        if(left<=0.)break;
    }
    ensure(left<1.e-9&&std::isfinite(z));
    return z;
}

inline Row adversary(Solver& s){
    return s.traverse<Best>(*s.tree,1,s.flow(1,1.),Solver::unit_mass(),0.);
}

struct Distribution {
    Row compatible;
    std::array<Row,2> priors{};
    Row anchor;
    explicit Distribution(Plan& p):compatible(p.base.pay(p.base.reach[0],{1,1,1})),
        anchor(adversary(p.safe)){
        for(int j=0;j<2;++j){
            const Public& a=j&&p.updated?*p.updated:p.base;
            double mass=0;
            for(int i=0;i<river::size;++i){
                ensure(compatible[i]>0&&a.reach[0][i]==p.base.reach[0][i]&&a.reach[1][i]>=0);
                mass+=priors[j][i]=compatible[i]*a.reach[1][i]/a.pairs;
            }
            ensure(std::abs(mass-1.)<1.e-9);
        }
        ensure(std::abs(average(anchor,p.base.reach[1])/p.base.pairs+p.result.baseline)<tolerance);
    }
    // Opponent reach is already normalized after excluding intersecting
    // pairs. Given a specific opponent hand, integrate compatible hero
    // cards before comparing policies. No hand can see the other's cards.
    Row difference(Solver& s)const{
        auto r=adversary(s);
        for(int i=0;i<river::size;++i){
            r[i]=(r[i]-anchor[i])/compatible[i];
            ensure(std::isfinite(r[i]));
        }
        return r;
    }
    static Order sort(const Row& x){
        Order order;
        std::iota(order.begin(),order.end(),0);
        std::sort(order.begin(),order.end(),[&](int a,int b){return x[a]>x[b];});
        return order;
    }
    double bound(const Row& x)const{
        auto ids=sort(x);
        return std::max(maximum(priors[0],x,ids,density),maximum(priors[1],x,ids,density));
    }
    Json metrics(const Row& loss,double weight,double against_model)const{
        const auto& base=priors[0];
        const auto& adapted=priors[1];
        const auto ids=sort(loss);
        const double a=maximum(base,loss,ids,density),b=maximum(adapted,loss,ids,density);
        return {{"weight",weight},{"modeled",against_model},{"original",average(base,loss)},
            {"conditioned",average(adapted,loss)},{"stressBase",a},{"stressAdapted",b},
            {"bound",std::max(a,b)},{"stress4",std::max(maximum(base,loss,ids,4.),
            maximum(adapted,loss,ids,4.))},{"peak",loss[ids.front()]}};
    }
};

// Reuse the two public solves already paid for. The worst security loss
// relative to the anchor is convex in the root mixture of realization
// plans. Keep the largest certified endpoint found by bisection and
// reproject the FULL tree, including conditional moves after a raise.
inline Json protect(Plan& plan,bool proof,const Bundle* adapted,const Betting& s,const Path& path){
    auto& r=plan.result;
    const Distribution costs(plan);
    Row before{},after{};
    const double old=r.weight,fit=r.ordinary;
    double high=old;
    int tested=0;
    if(plan.mixed){
        auto& game=*plan.mixed;
        before=after=costs.difference(game);
        ensure(std::abs(average(costs.priors[0],before)-(r.baseline-r.worst))<tolerance);
        auto at=[&](double t){
            Row mix;
            mix.fill(t);
            project(*game.tree,*plan.safe.tree,*plan.reply->tree,mix);
            ++tested;
            return costs.difference(game);
        };
        if(costs.bound(before)>r.budget){
            double low=0;
            for(int j=0;j<refinements;++j){
                double mid=(low+high)*.5;
                if(costs.bound(at(mid))<=r.budget)low=mid;
                else high=mid;
            }
            r.weight=low;
            after=at(low);
            r.worst=-game.value<Best>(1,1.);
            r.ordinary=game.value<Average>(0,0.);
            ensure(std::abs(average(costs.priors[0],after)-(r.baseline-r.worst))<tolerance);
        }
    }
    ensure(r.weight<=old&&r.weight>=0&&r.worst+ tolerance>=r.baseline-r.budget&&
        r.worst<=r.upper+tolerance&&costs.bound(after)<=r.budget+tolerance);
    Json report={{"cap",density},{"high",high},{"extra",tested},
        {"before",costs.metrics(before,old,fit)},{"after",costs.metrics(after,r.weight,r.ordinary)}};
    if(proof){
        // Diagnostic only. Compare the plans against the actual fixed
        // behavior used to compute the reply. This quantity never enters
        // the optimization or the practice-table worker's output.
        double anchor=r.baseline_fit,target=r.baseline_fit;
        if(plan.reply){
            ensure(adapted&&plan.updated);
            Solver fixed(*plan.updated,*adapted,s,path,0,wpk2::balance::adversary,plan.safe.clock);
            auto test=[&](double level){
                Row w;
                w.fill(level);
                project(*fixed.tree,*plan.safe.tree,*plan.reply->tree,w);
                return fixed.value<Average>(0,0.);
            };
            anchor=test(0.);
            target=plan.reply->value<Average>(0,0.);
            ensure(std::abs(test(r.weight)-std::lerp(anchor,target,r.weight))<tolerance);
        }
        Order cards{};
        for(int i=0;i<river::size;++i){
            const auto& h=plan.base.hand[i];
            cards[i]=h[0]*52+h[1];
        }
        report["proof"]={{"prior",costs.priors},{"before",before},{"after",after},
            {"hero",plan.base.reach[0]},{"other",plan.base.reach[1]},{"cards",cards},
            {"adapted",plan.updated?plan.updated->reach[1]:plan.base.reach[1]},
            {"fitSafe",anchor},{"fitReply",target}};
    }
    within(plan.safe.clock);
    return report;
}
} // namespace wpk2::envelope
