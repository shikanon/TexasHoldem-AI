#pragma once
// Conditional heads-up river certificate. The guarantee concerns this
// public range and finite action tree ONLY. No solver sees the deal seed.
#include "wpk9_river/solver.hpp"
#include "wpk9_history/style.hpp"
namespace wpk2::balance {
using namespace river;
constexpr int anchor_steps=96;
constexpr int response_steps=64;
constexpr double residual=.07;
constexpr double adversary=.15;
constexpr double risk=0.035;
constexpr double limit_chips=12.;
constexpr int cuts=4;
struct Result {
    double baseline=0,upper=0,worst=0,ordinary=0,baseline_fit=0;
    double weight=0,budget=0,proposed=0;
    int steps=0,tests=0;
};
// Mutate only the OTHER range. The responding hero's own range must not
// change with estimates of the opponent's tendencies.
inline void condition(Public& d,int rival,const Bundle& other,const Board& board,
                      const History& hist,Deadline clock){
    Deck deck({board[3],board[4]},board);
    Range r;
    if(!r.infer(rival,other,deck,hist,public_prefixes(board),0,clock))throw Timeout{};
    ensure(r.combos.size()==size);
    std::array<std::array<int,52>,52> index{};
    for(int i=0;i<size;++i)index[d.hand[i][0]][d.hand[i][1]]=i;
    for(auto& h:r.combos){
        int i=index[h.hand[0]][h.hand[1]];
        ensure(d.hand[i]==h.hand);
        d.reach[1][i]=h.weight;
        d.field[i]=h.field;
    }
    auto denom=d.pay(d.reach[1],{1,1,1});
    d.pairs=std::inner_product(d.reach[0].begin(),d.reach[0].end(),denom.begin(),0.);
    ensure(d.pairs>0&&d.pairs<=1.00000001);
}
// A single hidden choice at the root. At subsequent own decisions, the
// effective weight is conditional on the player's prior actions. Opponent
// actions are not evidence about that hidden choice given our own cards.
inline void project(Node& dst,const Node& safe,const Node& reply,const Row& w){
    ensure(dst.role==safe.role&&dst.role==reply.role&&dst.edges.size()==safe.edges.size()&&
           dst.edges.size()==reply.edges.size());
    for(size_t j=0;j<dst.edges.size();++j){
        auto& out=dst.edges[j];
        auto& a=safe.edges[j];
        auto& b=reply.edges[j];
        ensure(a.move==out.move&&b.move==out.move&&bool(a.next)==bool(out.next)&&
            bool(b.next)==bool(out.next));
        if(dst.role==1){
            if(out.next)project(*out.next,*a.next,*b.next,w);
            continue;
        }
        Row posterior;
        for(int i=0;i<size;++i){
            double joint=w[i]*b.policy[i];
            out.policy[i]=(1-w[i])*a.policy[i]+joint;
            posterior[i]=out.policy[i]>0?joint/out.policy[i]:0;
            ensure(posterior[i]>=0&&posterior[i]<=1);
        }
        if(out.next)project(*out.next,*a.next,*b.next,posterior);
    }
}
struct Plan {
    Public base;
    Solver safe;
    std::unique_ptr<Public> updated;
    std::unique_ptr<Solver> reply,mixed;
    Result result;
    const Solver& final_plan()const{return mixed?*mixed:safe;}
    Plan(const Bundle& model,const Bundle* adapted,double trust,const Betting& s,
         const Path& p,const History& hist,const Board& board,Deadline clock)
      :base(s,model,board,0,hist,clock),safe(base,model,s,p,0,1.,clock){
        ensure(trust>=0&&trust<=1);
        auto& r=result;
        safe.solve(anchor_steps);
        r.baseline=r.worst=-safe.value<Best>(1,1.);
        r.upper=safe.value<Best>(0,1.);
        r.baseline_fit=r.ordinary=safe.value<Average>(0,0.);
        ensure(r.upper>=r.baseline-1e-6);
        r.steps=anchor_steps;
        if(!adapted||!trust)return;
        r.budget=trust*std::min(limit_chips,risk*s.pot);
        r.proposed=(1-residual)*trust;
        updated=std::make_unique<Public>(base);
        condition(*updated,safe.rival,*adapted,board,hist,clock);
        reply=std::make_unique<Solver>(*updated,*adapted,s,p,0,adversary,clock);
        reply->solve(response_steps);
        r.steps+=response_steps;
        // All checks below use the ORIGINAL public distribution and a best
        // response over every legal private hand in the reduced tree.
        mixed=std::make_unique<Solver>(base,model,s,p,0,1.,clock);
        auto score=[&](double level){
            Row w;
            w.fill(level);
            project(*mixed->tree,*safe.tree,*reply->tree,w);
            ++r.tests;
            return -mixed->value<Best>(1,1.);
        };
        double candidate=score(r.proposed);
        if(candidate>=r.baseline-r.budget){
            r.weight=r.proposed;
            r.worst=candidate;
        }else{
            double high=r.proposed;
            // Always retain a feasible lower endpoint. Convex mixing of
            // realization plans yields a concave security value in level.
            for(int j=0;j<cuts;++j){
                double w=.5*(high+r.weight);
                if(score(w)>=r.baseline-r.budget)r.weight=w;
                else high=w;
            }
            r.worst=score(r.weight);
        }
        r.ordinary=mixed->value<Average>(0,0.);
        ensure(r.worst+1.e-6>=r.baseline-r.budget&&r.worst<=r.upper+1.e-6);
        within(clock);
    }
    double posterior(const History& hist,size_t offset,int hand)const{
        if(!reply)return 0;
        double w=result.weight;
        const Node* a=safe.tree.get();
        const Node* b=reply->tree.get();
        for(size_t i=offset;i<hist.size();++i){
            ensure(a&&b);
            const auto e=std::find_if(a->edges.begin(),a->edges.end(),
                [&](auto& f){return f.move==hist[i].move;});
            ensure(e!=a->edges.end());
            const auto& f=b->edges[e-a->edges.begin()];
            if(!a->role){
                double mass=w*f.policy[hand];
                double denom=(1-w)*e->policy[hand]+mass;
                w=denom>0?mass/denom:0;
            }
            a=e->next.get();b=f.next.get();
        }
        return w;
    }
};
} // namespace wpk2::balance

