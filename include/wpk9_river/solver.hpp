#pragma once
#include "wpk9_river/public.hpp"

namespace wpk2::river {
// The utility of the adversary is the negative of the player's exact net
// payoff. This accounts for changes in fees without assuming that the
// opponent actually pockets those fees. It is a pessimistic local model.
struct Readout {
    int hands=0,nodes=0,turns=0,prior_moves=0;
    double prior_mass=0,normalizer=0,fit=0,defense=0,lower=0,upper=0,expected=0;
    double own_reach=0,other_reach=0;
    std::array<double,6> values{},prob{};
};
enum Mode { Train, Average, Best };
struct Solver {
    const Public& pub;
    Deadline clock;
    int rival=-1,nodes=0;
    double robust;
    std::unique_ptr<Node> tree;
    // Used only by the off-table evaluator. Fix the policy at the first
    // decision and allow optimal reactions on all later branches.
    bool fixed_root=false;
    Solver(const Public& d,const Bundle& model,const Betting& s,const Path& path,int panel,
            double adversary,Deadline limit):pub(d),clock(limit),robust(adversary){
        ensure(robust>=0&&robust<=1);
        for(int i=0;i<9;++i)if(i!=s.actor&&s.live[i])rival=i;
        tree=std::make_unique<Node>(d,model,s,rival,panel,s,path,0,limit,nodes);
        tree->mix(pub.field);
        within(clock);
    }

    struct Flow {
        Row free,locked;
        Row both()const{
            Row combined;
            for(int i=0;i<size;++i)combined[i]=free[i]+locked[i];
            return combined;
        }
        Flow walk(const Edge& e)const {
            Flow branch;
            for(int i=0;i<size;++i){
                branch.free[i]=free[i]*e.policy[i];
                branch.locked[i]=locked[i]*e.fixed[i];
            }
            return branch;
        }
    };
    Flow flow(int seat,double alpha)const{
        if(seat==1)alpha=1;
        Flow r;
        for(int i=0;i<size;++i){
            auto mass=pub.reach[1-seat][i];
            r.free[i]=alpha*mass;
            r.locked[i]=(1-alpha)*mass;
        }
        return r;
    }
    // No maximization over private opponent cards. Each component of a Row
    // integrates over every compatible opposing hand before regret matching
    // or taking a best response at that publicly observed action sequence.
    template<Mode mode>
    Row traverse(Node& n,int seat,const Flow& enemy,const Row& own,double weight,
                 const Node* watch=nullptr,int focus=-1,Readout* result=nullptr){
        within(clock);
        const bool mine=n.role==seat;
        const bool committed=fixed_root&&tree.get()==&n;
        Row value{};
        std::array<Row,6> by_move;
        const auto mass=enemy.both();
        if constexpr(mode==Average){
            if(watch==&n){
                ensure(mine&&focus>=0&&result);
                result->own_reach=own[focus];
                result->other_reach=pub.pay(mass,{1,1,1})[focus];
            }
        }
        if constexpr(mode==Best)if(mine&&!committed)value.fill(-std::numeric_limits<double>::infinity());
        for(auto& e:n.edges){
            auto& q=by_move[e.key];
            Row occ;
            if(mine){
                for(int i=0;i<size;++i)occ[i]=own[i]*e.policy[i];
                if constexpr(mode==Train)if(weight>0)
                    for(int i=0;i<size;++i)e.total[i]+=weight*occ[i];
            }
            auto terminal=[&](const Row& r){
                const auto& u=e.money;
                return pub.pay(r,seat==0?u:Payout{-u[2],-u[1],-u[0]});
            };
            if(mine){
                q=e.next?traverse<mode>(*e.next,seat,enemy,occ,weight,watch,focus,result):terminal(mass);
                if(mode==Best&&!committed){
                    for(int i=0;i<size;++i)value[i]=std::max(value[i],q[i]);
                }else{
                    for(int i=0;i<size;++i)value[i]+=q[i]*e.policy[i];
                    if constexpr(mode==Average)if(watch==&n){
                        result->values[e.key]=q[focus];
                        result->prob[e.key]=e.policy[focus];
                    }
                }
            }else{
                auto r=enemy.walk(e);
                q=e.next?traverse<mode>(*e.next,seat,r,own,weight,watch,focus,result):terminal(r.both());
                for(int i=0;i<size;++i)value[i]+=q[i];
            }
        }
        if constexpr(mode==Train)if(mine&&!committed){
            for(auto& e:n.edges)for(int i=0;i<size;++i)
                e.regret[i]=std::max(0.,e.regret[i]+(by_move[e.key][i]-value[i]));
            n.normalize(false);
        }
        return value;
    }
    static Row unit_mass(){Row w;w.fill(1.);return w;}
    template<Mode mode>
    double value(int role,double ratio,const Node* watch=nullptr,int focus=-1,Readout* result=nullptr){
        auto q=traverse<mode>(*tree,role,flow(role,ratio),unit_mass(),0,watch,focus,result);
        auto& probs=pub.reach[role];
        return std::inner_product(q.begin(),q.end(),probs.begin(),0.)/pub.pairs;
    }
    void solve(int turns){
        ensure(turns>0);
        const auto own=unit_mass();
        auto v=flow(0,robust),h=flow(1,1);
        for(int t=1;t<=turns;++t){
            double w=std::max(0,t-turns/4);
            traverse<Train>(*tree,0,v,own,w);
            traverse<Train>(*tree,1,h,own,w);
        }
        tree->normalize(true);
        within(clock);
    }
    Readout report(const Node& selected,int focus,int turns){
        Readout r;
        r.hands=size;r.turns=turns;r.nodes=nodes;r.prior_mass=1-robust;
        r.normalizer=pub.pairs;
        r.expected=value<Average>(0,robust,&selected,focus,&r);
        r.fit=value<Average>(0,0.);
        r.defense=-value<Best>(1,1.);
        r.upper=value<Best>(0,robust);
        r.lower=(1-robust)*r.fit+robust*r.defense;
        const double margin=1e-7*std::max(1.,std::abs(r.expected));
        ensure(r.lower<=r.expected+margin&&r.expected<=r.upper+margin);
        within(clock);
        return r;
    }
};

// Reconstruct the first rights-to-act at a heads-up river. When our bet is
// followed by an on-tree raise, continue with the same joint plan, including
// the posteriors of both opponent types. Off-tree action sizes are handled
// by the original search with the complete observed history.
inline Study search(const Bundle& model,const Betting& s,const Path& p,const History& history,
                    Hand h,const Board& b,int panel,int iterations,Deadline deadline,Advice& a,
                    Readout& audit,double adversary=.50){
    auto fallback=[&]{return polish(model,s,p,history,h,b,panel,iterations,deadline,a);};
    if(s.street!=3||s.live.count()!=2||a.menu.dominated||iterations<16)return fallback();
    const auto start=std::find_if(history.begin(),history.end(),[&](const Frame& f){
        return f.state.street==3&&f.state.live.count()==2&&f.state.actor==s.actor;
    });
    // An all-in already facing us with no earlier decision here has no
    // opponent replies left. The frozen engine already enumerates it.
    if(start==history.end()&&!s.can_raise()&&a.menu.closing)return fallback();
    try{
        const auto& root=start==history.end()?s:start->state;
        const auto& path=start==history.end()?p:start->path;
        const size_t offset=start-history.begin();
        Public d(root,model,b,panel,History(history.begin(),start),deadline);
        Solver game(d,model,root,path,panel,adversary,deadline);
        const auto* selected=game.tree->branch(history,offset);
        if(!selected||selected->role)return fallback();
        const int turns=std::min(64,iterations);
        game.solve(turns);
        Readout r=game.report(*selected,d.index(h),turns);
        if(r.other_reach<1e-12||r.own_reach<1e-12)return fallback();
        const auto& m=a.menu;
        const int base=argmax(m,a.scores);
        double total=0;
        for(int k=0;k<=fold;++k)if(m.ok[k])total+=r.prob[k];
        if(total<1e-12)return fallback();
        r.prior_moves=history.size()-offset;
        Study z;z.attempted=z.accepted=z.enumerated=true;z.samples=turns;
        z.fraction=1;
        // Public tree statistics are over the root distribution. The
        // returned per-move payoffs are conditional on the queried hand.
        for(int k=0;k<=fold;++k){
            if(!m.ok[k])continue;
            a.prob[k]=float(r.prob[k]/total);
            const bool present=std::any_of(selected->edges.begin(),selected->edges.end(),
                                          [&](const auto& e){return e.key==k;});
            if(!present||k==fold)a.scores[k]=z.mean[k]=0;
            else {
                double net=r.values[k]/r.other_reach+s.paid[s.actor]-root.paid[s.actor];
                z.mean[k]=a.scores[k]=net/m.scale;
            }
        }
        int best=argmax(m,a.prob);
        z.changed=best!=base;
        audit=r;
        return z;
    }catch(const Timeout&){
        Study z;z.attempted=z.limited=true;
        return z;
    }
}
} // namespace wpk2::river
