#pragma once
#include "wpk9_v2/belief.hpp"

namespace wpk2::look {
// Values indexed by a loss, split or win in a heads-up showdown. The other
// seven seats may have contributed chips, including to unmatched layers.
using Payout=std::array<double,3>;
inline Payout outcomes(const Betting& root,const Betting& end,int rival,int panel) {
    if(!end.done())throw std::logic_error("unfinished endgame");
    Payout pay;
    for(int k=0;k<3;++k) {
        Chips rank{};
        rank[root.actor]=k;rank[rival]=1;
        pay[k]=settle(end,root.button(),6,rules(panel),rank).net[root.actor]+root.paid[root.actor];
    }
    return pay;
}
// Turn all-in with one opponent. Integrate over 1035 private combinations
// and all 44 remaining river cards, without resampling a card already dealt.
inline bool turn_close(const Betting& s,Hand h,const Board& b,int panel,const Range& range,
                       Deadline timer,const Menu& m,Probs& mean,Probs& loss) {
    auto end=s;
    end.act(s.actor,m.move[0]);
    auto pay=outcomes(s,end,range.seat,panel);
    const auto dead=Deck(h,b).occupied;
    Board river=b;
    river.push_back(0);
    double ev=0,risk=0;
    int i=0;
    for(const auto& c:range.combos){
        if(++i%32==0&&timer.expired())return false;
        int n=0;
        std::array<int,3> counts{};
        for(int v=0;v<52;++v)if(!((c.bits|dead)&(1ull<<v))){
            river.back()=v;
            int x=hu::rank7(h,river),y=hu::rank7(c.hand,river);
            ++counts[1+(x>y)-(x<y)];
            ++n;
        }
        if(n!=44)throw std::logic_error("invalid turn runout");
        for(int j=0;j<3;++j){
            ev+=c.weight*counts[j]*pay[j]/n;
            risk+=c.weight*counts[j]*std::max(0.,-pay[j])/n;
        }
    }
    mean[0]=ev/m.scale;loss[0]=risk/m.scale;
    return true;
}

// A bounded response game, complete in cards and opponent action menu.
// After a further opponent raise our continuation is limited to call/fold.
// Maximize once per publicly observed reply after marginalizing over all
// compatible hands. Never maximize separately for each private realization.
inline bool river_reply(const Bundle& model,const Betting& s,const Path& path,Hand h,
        const Board& b,int panel,const Range& range,Deadline timer,const Menu& m,
        Probs& mean,Probs& loss) {
    struct HandView { Cards cards; int cmp; };
    std::vector<HandView> views;
    views.reserve(range.combos.size());
    const int hero=hu::rank7(h,b);
    for(const auto& c:range.combos) {
        auto v=Cards(c.hand,b);
        views.push_back({v,1+(hero>v.rank)-(hero<v.rank)});
    }
    for(int k=0;k<actions;++k)if(m.ok[k]){
        auto next=s;
        auto p=path;
        auto a=m.move[k];
        p.add(s,a);
        next.act(s.actor,a);
        double ev=0,risk=0;
        if(next.done()){
            auto pay=outcomes(s,next,range.seat,panel);
            for(size_t i=0;i<views.size();++i){
                double gain=pay[views[i].cmp],w=range.combos[i].weight;
                ev+=gain*w;risk+=std::max(0.,-gain)*w;
            }
        }else{
            if(next.actor!=range.seat)throw std::logic_error("river actor");
            Menu replies(next,p,panel);
            std::array<Payout,6> masses{};
            for(size_t i=0;i<views.size();++i){
                if((i&127)==0&&timer.expired())return false;
                const auto& c=range.combos[i];
                auto x=features(next,p,views[i].cards,replies,panel);
                auto logits=model.likelihood.nets[0].eval(x);
                auto field=predict(logits,replies,0),learned=predict(logits,replies,1);
                for(int j=0;j<=fold;++j){
                    const double prob=field[j]*c.field+learned[j]*(1-c.field);
                    masses[j][views[i].cmp]+=c.weight*prob;
                }
            }
            for(int j=0;j<=fold;++j)if(!j||replies.ok[j]){
                auto end=next;
                end.act(range.seat,replies.move[j]);
                const bool recourse=!end.done();
                if(recourse) {
                    if(end.actor!=s.actor||!end.call())throw std::logic_error("bad river reply");
                    end.act(s.actor,{Kind::Call});
                }
                auto pay=outcomes(s,end,range.seat,panel);
                double value=0,down=0,total=0;
                for(int z=0;z<3;++z){
                    double weight=masses[j][z];
                    total+=weight;
                    value+=weight*pay[z];
                    down+=weight*std::max(0.,-pay[z]);
                }
                if(recourse){
                    double fold_cost=(next.paid[s.actor]-s.paid[s.actor])*total;
                    if(value-model.opt.risk*down < -(1+model.opt.risk)*fold_cost){
                        value=-fold_cost;down=fold_cost;
                    }
                }
                ev+=value;risk+=down;
            }
        }
        mean[k]=ev/m.scale;loss[k]=risk/m.scale;
    }
    return !timer.expired();
}
} // namespace wpk2::look
