#pragma once
#include "wpk9_v2/belief.hpp"
#ifdef WPK2_ENDGAME
#include "wpk9_v2/endgame.hpp"
#endif

namespace wpk2::look {
struct Study {
    bool attempted=false,accepted=false,limited=false,changed=false,enumerated=false;
    int samples=0,trials=0;
    float fraction=0;
    Probs mean{},error{},loss{};
    std::vector<double> effective,field;
};
struct World {
    struct Cell { bool filled=false; Cards view; };
    std::array<std::array<Cell,9>,4> cell{};
    std::array<Hand,9> hand{};
    std::array<int,9> family{};
    Chips rank{};
    Prefixes board{};
    uint64_t key=0;
    // Independent marginals conditioned jointly on card disjointness.
    // Reject the entire assignment on a collision: a sequential renormalization
    // would in general bias the posterior of the first opponent.
    bool sample(int hero,Hand h,const Board& b,const Deck& deck,const std::vector<Range>& ranges,
                Draws& draws,Study& stats) {
        uint64_t busy;
        int rejects=0;
        for(;;){
            if(++rejects>128)return false;
            ++stats.trials;
            busy=deck.occupied;
            bool valid=true;
            for(const auto& range:ranges) {
                const auto& pair=range.sample(draws.get());
                if(busy&pair.bits){valid=false;break;}
                int seat=range.seat;
                hand[seat]=pair.hand;
                family[seat]=draws.get()<pair.field?0:1;
                busy|=pair.bits;
            }
            if(valid)break;
        }
        hand[hero]=h;
        Board full=b;
        while(full.size()<5) {
            int card=deck.card[int(52*draws.get())];
            if(busy&(1ull<<card))continue;
            full.push_back(card);
            busy|=1ull<<card;
        }
        board=public_prefixes(full);
        rank[hero]=hu::rank7(h,full);
        for(const auto& range:ranges)rank[range.seat]=hu::rank7(hand[range.seat],full);
        key=hash64(draws.key+=0x9e3779b97f4a7c15ULL);
        return true;
    }
    const Cards& view(int street,int a){
        auto& c=cell[street][a];
        if(!c.filled){c.view=Cards(hand[a],board[street]);c.filled=true;}
        return c.view;
    }
    int play(const Bundle& model,const Betting& root,const Path& path,Action first,int panel) {
        const int hero=root.actor;
        auto s=root;
        auto p=path;
        auto act=[&](Action a){p.add(s,a);s.act(s.actor,a);};
        act(first);
        std::array<std::array<int,9>,4> order{};
        while(!s.done()){
            if(!s.live[hero])break;
            const int a=s.actor;
            auto& j=order[s.street][a];
            if(j>=1024)throw std::runtime_error("too many simulated moves");
            const double u=unit(key+uint64_t(9*s.street+position(a,s.button()))*1024+j++);
            if(a==hero){
                // The solver never recurses into a fresh search, and the
                // sampled hand or full runout is not part of the hero view.
                Advice advice(model.value,s,p,hand[a],board[s.street],panel);
                act(advice.menu.move[choose(advice.prob,u)]);
            }else{
                Menu m(s,p,panel);
                auto x=features(s,p,view(s.street,a),m,panel);
                auto prob=predict(model.likelihood.nets[0].eval(x),m,family[a]);
                act(m.move[choose(prob,u)]);
            }
        }
        if(!s.live[hero])return root.paid[hero]-s.paid[hero];
        return settle(s,root.button(),6,rules(panel),rank).net[hero]+root.paid[hero];
    }
};
inline int argmax(const Menu& m,const Probs& scores){
    int best=-1;
    for(int i=0;i<=fold;++i)if(m.ok[i]&&(best==-1||scores[i]>scores[best]))best=i;
    return best;
}
inline Study polish(const Bundle& model,const Betting& s,const Path& p,const History& history,
                    Hand h,const Board& b,int panel,int max_samples,Deadline timer,Advice& a) {
    Study r;
    const auto& m=a.menu;
    const auto& cfg=model.opt;
    int n=int(s.live.count())-1;
    const bool last=m.closing&&!s.can_raise();
    const float strength=last?cfg.closing:s.street?cfg.post:cfg.pre;
    if(!strength||n>int(cfg.opponents)||m.dominated||(!m.ok[fold]&&last)||
        (!last&&(m.pot<(s.street?cfg.post_min:cfg.pre_min)||
        (!s.street&&p.st[0].raises<cfg.pre_raises))))return r;
    int base=argmax(m,a.scores);
    if(cfg.gate>0&&!last){
        float gap=100;
        for(int k=0;k<=fold;++k)if(m.ok[k]&&k!=base)gap=std::min(gap,a.scores[base]-a.scores[k]);
        if(gap>cfg.gate)return r;
    }
    r.attempted=true;
    auto abort=[&](){r.limited=true;return r;};
    auto prefixes=public_prefixes(b);
    Deck deck(h,b);
    std::vector<Range> ranges;
    ranges.reserve(n);
    // Relative seat order also preserves global button rotation invariance.
    for(int i=1;i<9;++i){
        int seat=(s.actor+i)%9;
        if(!s.live[seat])continue;
        auto& z=ranges.emplace_back();
        if(!z.infer(seat,model,deck,history,prefixes,panel,timer))return abort();
        r.effective.push_back(z.effective);
        r.field.push_back(z.field);
    }
#ifdef WPK2_ENDGAME
    if(n==1&&((s.street==2&&last)||(s.street==3&&!last))){
        const bool ok=s.street==2?
            turn_close(s,h,b,panel,ranges[0],timer,m,r.mean,r.loss):
            river_reply(model,s,p,h,b,panel,ranges[0],timer,m,r.mean,r.loss);
        if(!ok)return abort();
        r.enumerated=true;
        r.samples=int(ranges[0].combos.size());
        r.fraction=strength;
    }else
#endif
    if(last&&s.street==3&&n==1){
        // Exact conditional payoff under the estimated range, including ties
        // and odd chips. The range itself is learned, not an exact equilibrium.
        Betting end=s;
        end.act(s.actor,m.move[0]);
        std::array<double,3> profit;
        for(int i=0;i<3;++i){
            Chips z{};
            z[s.actor]=i;z[ranges[0].seat]=1;
            profit[i]=settle(end,s.button(),6,rules(panel),z).net[s.actor]+s.paid[s.actor];
        }
        double sum=0,down=0;
        int hero=hu::rank7(h,b);
        for(const auto& c:ranges[0].combos){
            int rank=hu::rank7(c.hand,b);
            double chips=profit[1+(hero>rank)-(hero<rank)];
            sum+=c.weight*chips;
            down+=c.weight*std::max(0.,-chips);
        }
        r.enumerated=true;
        r.samples=int(ranges[0].combos.size());
        r.mean[0]=sum/m.scale;r.loss[0]=down/m.scale;
        r.fraction=strength;
    }else{
        // Common random numbers address future draws by seat, street and
        // occurrence. Opponent and hero branches share deals, not decisions.
        Draws draws{0xfb18991ba55eull};
        std::array<double,6> sums{},loss{},d2{};
        int target=std::min(max_samples,int(cfg.samples));
        if(target<16)return abort();
        for(int sample=0;sample<target;++sample){
            if((sample&7)==0&&timer.expired())return abort();
            World w;
            if(!w.sample(s.actor,h,b,deck,ranges,draws,r))return abort();
            std::array<double,6> pay{};
            for(int k=0;k<actions;++k)if(m.ok[k])
                pay[k]=w.play(model,s,p,m.move[k],panel)/double(m.scale);
            for(int k=0;k<=fold;++k)if(m.ok[k]){
                auto diff=pay[k]-pay[base];
                sums[k]+=pay[k]; loss[k]+=std::max(0.,-pay[k]);
                d2[k]+=diff*diff;
            }
            ++r.samples;
        }
        double count=r.samples;
        for(int k=0;k<=fold;++k)if(m.ok[k]){
            double d=sums[k]-sums[base];
            r.mean[k]=sums[k]/count;
            r.loss[k]=loss[k]/count;
            r.error[k]=std::sqrt(std::max(0.,d2[k]-d*d/count)/(count*(count-1)));
        }
        r.fraction=strength*count/(count+cfg.prior_samples);
    }
    if(timer.expired())return abort();
    // Paired uncertainty regularizes changes relative to the base mode.
    // Subtract a common offset so the monetary fold reference remains zero.
    for(int k=0;k<actions;++k)if(m.ok[k]){
        float ev=r.mean[k]-cfg.risk*r.loss[k]-cfg.uncertainty*(r.error[k]-r.error[fold]);
        a.scores[k]=std::lerp(a.scores[k],ev,r.fraction);
    }
    a.prob=distribution(m,a.scores,cfg.temperature);
    r.accepted=true;
    r.changed=argmax(m,a.scores)!=base;
    return r;
}
} // namespace wpk2::look
