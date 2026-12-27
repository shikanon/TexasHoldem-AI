#pragma once

#include "multi/settlement.hpp"
#include "multi/preflop_prior.hpp"
#include <bit>
#include <cmath>
#include <numeric>

namespace multi::bp {
using Dist=std::array<double,4>;
using hu::Action;
using hu::Kind;

inline int hand_id(hu::Hand h) {
    int a=h[0]%13,b=h[1]%13;
    if ((a<b)==(h[0]/13==h[1]/13)) std::swap(a,b);
    return a*13+b;
}
inline double percentile(int id,int field) {
    static const auto pct=[] {
        std::array<std::array<double,169>,8> p{};
        for (int n=0;n<8;++n) for (int i=0;i<169;++i) {
            double lower=0;
            for (int j=0;j<169;++j) {
                const int mass=j/13==j%13 ? 6 : j/13>j%13 ? 4 : 12;
                lower+=mass*(equity_ppm[j][n]<equity_ppm[i][n] ? 1. :
                             equity_ppm[j][n]==equity_ppm[i][n] ? .5 : 0.);
            }
            p[n][i]=lower/1326;
        }
        return p;
    }();
    return pct[field-2][id];
}

// Value ordering for the small offline abstraction. Counts only the
// actor's own cards and the board as revealed on this street.
inline double post_value(hu::Hand h,const hu::Board& b) {
    std::array<int,13> board{},all{};
    std::array<int,4> suits{};
    int top=-1;
    unsigned mask=0;
    for (int c:b) { ++board[c%13]; top=std::max(top,c%13); ++suits[c/13]; mask|=1u<<(c%13); }
    all=board;
    for (int c:h) { ++all[c%13]; ++suits[c/13]; mask|=1u<<(c%13); }
    int best=0;
    if (b.size()==5) best=hu::rank7(h,b);
    else {
        std::array<int,5> five{h[0],h[1],b[0],b[1],b[2]};
        best=hu::rank5(five);
        if (b.size()==4) for (int& c:five) {
            int old=c; c=b[3]; best=std::max(best,hu::rank5(five)); c=old;
        }
    }
    int type=best>>20;
    const int high=std::max(h[0]%13,h[1]%13);
    bool pair=false, highpair=false, trips=false;
    for (int c:h) {
        int r=c%13;
        pair|=all[r]>=2;
        highpair|=all[r]>=2 && r>=top;
        trips|=all[r]>=3;
    }
    double p=.08+.026*high;
    if (pair) p=highpair ? .78+.008*high : .44+.017*high;
    if (type==2 && pair && std::count(board.begin(),board.end(),2)==0) p=.91;
    if (type>=3 && (trips || type>=4)) p=.93+.012*(type-3);
    if (b.size()==5 && best==hu::rank5({b[0],b[1],b[2],b[3],b[4]})) p=.32;
    if (b.size()<5 && type<4) {
        bool flush=(suits[h[0]/13]==4 || suits[h[1]/13]==4);
        unsigned outs=0;
        for (int lo=-1;lo<=8;++lo) {
            unsigned missing=(lo<0 ? 0x100fu : 31u<<lo)&~mask;
            if (std::has_single_bit(missing)) outs|=missing;
        }
        p+=(1-p)*(flush*.32+.105*std::popcount(outs))*(b.size()==3 ? 1. : .65);
    }
    return std::clamp(p,.01,.995);
}

struct Path {
    int raises=0, flats=0;
    Path next(Action a,bool street_change) const {
        if (street_change) return {};
        return {raises+(a.kind==Kind::Raise),a.kind==Kind::Raise ? 0 : flats+(a.kind==Kind::Call)};
    }
};
struct Choice {
    std::array<Action,4> moves{};
    Dist prior{};
    int key=0;
};
constexpr int bins=12, pre=9*6*bins, cells=pre+3*3*4*bins;
inline int bucket(double pct) {
    constexpr std::array<double,bins-1> cuts{.14,.28,.42,.54,.64,.72,.79,.85,.90,.95,.98};
    return int(std::upper_bound(cuts.begin(),cuts.end(),pct)-cuts.begin());
}
inline int situation(const Betting& s,Path h) {
    if (!s.street) {
        if (!h.raises) return h.flats ? 1 : 0; // first in, isolation
        if (h.raises==1) return h.flats ? 3 : 2; // facing open, squeeze
        return h.raises==2 ? 4 : 5;
    }
    return !s.call() ? 0 : h.raises>=2 ? 3 : 2LL*s.call()<=s.pot ? 1 : 2;
}
inline int key(const Betting& s,Path h,double strength) {
    const int pos=(s.actor+9-s.button())%9;
    int spot=situation(s,h);
    const int n=int(s.live.count());
    return (s.street ? pre+((s.street-1)*12+(n==2?0:n<=4?1:2)*4+spot)*bins :
        (pos*6+spot)*bins)+bucket(strength);
}
inline int room(int ante,Fees f) {
    return (ante==6 ? 3 : 0)+(f.mode==FeeMode::FlopOnly ? 0 : f.mode==FeeMode::EveryHand ? 1 : 2);
}
inline Choice options(const Betting& s, Path h, double strength, Fees f) {
    const int cost=s.call(),seat=s.actor,price=cost+s.bet[seat];
    const long long pot=s.pot+cost;
    const int pos=(seat+9-s.button())%9, n=int(s.live.count());
    const bool late=pos==0 || pos>=7;
    const bool jam=cost && cost==s.stack[seat];
    const double odds=double(cost)/pot;
    const double forced=std::clamp(double(pot)/s.big_blind(),1.,14.);
    const double effective=double(s.stack[seat]-cost)/pot;
    const double edge=s.street ? .31+.035*(n-2)+.94*odds :
        .37+.037*(n-2)+.95*odds+.065*std::min(3,h.raises)-.055*late
        -.012*std::max(0.,forced-7.)+.04*(h.flats>0 && h.raises>0);
    const double taper=std::clamp((1.-strength)/.07,0.,1.);
    double fold=cost ? .002+.994*taper/(1+std::exp(13*(strength-std::min(.955,edge)))) : 0.;
    bool burning=false;
    // A closing call may burn the entire pot at the fixed-fee cliff.
    if (cost && f.mode==FeeMode::Fixed100 && pot>=100 && pot-100<cost) {
        Betting closed=s;
        closed.act(seat,{Kind::Call});
        burning=closed.done() && closed.pot>=100 && closed.pot-100<cost;
        if (!burning) fold+=.2*(1.-fold);
    }
    const double threshold=s.street ? .77+.018*(n-2)+.055*(cost>0) :
        .705+.021*(n-2)+.075*std::min(3,h.raises)-.07*late;
    const double raise=s.can_raise() && !jam ? (1-fold)*(.028+.85/(1+std::exp(18*(threshold-strength)))) : 0.;
    const double big=std::clamp(.20+.32*strength-.13*(effective<1),.1,.8);
    Choice d;
    d.key=key(s,h,strength);
    d.prior={fold,1-fold-raise,raise*(1-big),raise*big};
    if (burning) { d.prior[0]+=d.prior[1]; d.prior[1]=0; }
    d.moves[0]={Kind::Fold};
    d.moves[1]={cost ? Kind::Call : Kind::Check};
    if (raise) {
        const auto size=[&](long long to) { return int(std::clamp<long long>(to,s.min_to(),s.max_to())); };
        long long small=price+pot/3, large=price+3*pot/4;
        if (!s.street && !h.raises) {
            small=(5LL+2*h.flats)*s.big_blind()/2;
            large=std::max(large,(4LL+h.flats)*s.big_blind());
        } else if (!s.street) {
            small=std::max(small,(h.raises>1 ? 2LL : 3LL)*price);
            large=std::max(large,small+pot/3);
        }
        if (f.mode==FeeMode::Fixed100 && pot<100 && pot+2*(small-price)>=100)
            small=price+(99-pot)/2;
        d.moves[2]={Kind::Raise,size(small)};
        d.moves[3]={Kind::Raise,size(large)};
        if (d.moves[2]==d.moves[3]) { d.prior[2]+=d.prior[3]; d.prior[3]=0; }
    }
    return d;
}

// Mix only actions present in the exact current menu. Missing or rare rows
// shrink to the positional, price- and stack-aware prior.
inline Dist blend(const Choice& d,const Dist& policy,double weight) {
    double sum=0;
    for (int i=0;i<4;++i) if (d.prior[i]>0) sum+=std::max(0.,policy[i]);
    Dist out=d.prior;
    if (sum>0) for (int i=0;i<4;++i) if (out[i]>0)
        out[i]+=(std::max(0.,policy[i])/sum-out[i])*weight;
    return out;
}
} // namespace multi::bp
