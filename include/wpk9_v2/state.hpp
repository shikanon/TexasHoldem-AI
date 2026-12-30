#pragma once
#include "wpk9_v2/cards.hpp"
#include <limits>

namespace wpk2 {
constexpr int inputs=112;
constexpr int actions=5,fold=5;
using Vector=std::array<float,inputs>;
using Probs=std::array<float,actions+1>;
using Scores=std::array<float,16>;

inline Fees rules(int panel) {
    if(panel<0||panel>5)throw std::invalid_argument("expected 3/6 WPK9 room 0..5");
    return {std::array{FeeMode::FlopOnly,FeeMode::EveryHand,FeeMode::Fixed100}[panel%3],
        Rounding::Floor,Allocation::Proportional};
}
inline int position(int seat,int button){return (seat+15-button)%9;} // UTG..BB
inline float logratio(double x,double y) {return float(std::log1p(x/y));}
inline float clip(float x,float lo=0,float hi=1){return std::clamp(x,lo,hi);}

struct Street {
    int raises=0,flats=0,checks=0,first=-1,last=-1,to=0;
    int size=0;
    unsigned raised=0,called=0,checked=0;
    float fraction=0;
    void add(int actor,Action a,int target,int pot,int call,int live){
        size=std::max(size,live);
        if(a.kind==Kind::Raise) {
            if(first<0)first=actor;
            last=actor; raised|=1u<<actor;
            ++raises; flats=0; to=a.to;
            fraction=float(a.to-target)/(pot+call);
        }else if(a.kind==Kind::Call){
            called|=1u<<actor; ++flats;
        }else if(a.kind==Kind::Check){
            checked|=1u<<actor; ++checks;
        }
    }
};
struct Path {
    std::array<Street,4> st{};
    void add(const Betting& s,Action a){
        st[s.street].add(s.actor,a,s.bet[s.actor]+s.call(),s.pot,s.call(),s.live.count());
    }
    bp::Path legacy(const Betting& s)const {
        auto& t=st[s.street]; return {t.raises,t.flats};
    }
};

// Passive, four sizes, and an explicit fold valued at exactly zero. Illegal or
// duplicate amounts never enter the softmax or the loss. Values are raises TO.
struct Menu {
    std::array<Action,6> move{};
    std::array<bool,6> ok{};
    int price=0,call=0,pot=0,behind=0;
    int active=0,remaining=0,allin=0,largest=0,smallest=0,cover=0;
    bool dominated=false,closing=false;
    int top_return=0;
    float scale=1;
    Menu(const Betting& s,const Path& path,int panel){
        const int a=s.actor;
        const auto& t=path.st[s.street];
        call=s.call(); price=s.bet[a]+call; pot=s.pot+call;
        behind=s.stack[a]-call;
        smallest=s.stack[a];
        for(int i=0;i<9;++i)if(s.live[i]&&i!=a){
            allin+=!s.stack[i];
            const int left=std::max(s.stack[i]+s.bet[i]-price,0);
            if(left){
                ++active;
                smallest=std::min(smallest,left);
                largest=std::max(largest,left);
                remaining+=((i+8-s.button())%9)>((a+8-s.button())%9);
                cover+=left>=behind;
            }
        }
        int eff=std::min(behind,largest);
        scale=pot+.07f*eff;
        ok[0]=true; move[0]=Action{call?Kind::Call:Kind::Check};
        ok[fold]=bool(call); move[fold]=Action{Kind::Fold};
        if(call){
            auto after=s;
            after.act(a,move[0]);
            closing=after.done();
            if(closing){
                Chips best{}; best[a]=1;
                top_return=settle(after,s.button(),6,rules(panel),best).net[a]+s.paid[a];
                if(top_return<0){dominated=true; ok[0]=false;}
            }
        }
        if(!s.can_raise())return;
        const auto lo=s.min_to(),hi=s.max_to();
        const bool opening=!s.street&&!t.raises;
        const bool cliff=panel%3==2 && pot<100;
        const auto amt=[&](double inc) -> long long {return price+std::llround(inc);};
        std::array<long long,4> to{amt(.30*pot),amt(.64*pot),amt(pot),amt(1.6*pot)};
        if(opening){
            to[0]=12+3*t.flats;
            to[1]=18+6*t.flats;
            to[2]=std::max(to[1]+6,amt(.74*pot));
            to[3]=amt(1.35*pot);
        }
        if(cliff) {
            // Give the net-value model a sub-cliff option in addition to
            // normal sizes. The full simulator handles all callers/refunds.
            long long edge=price+(99-pot)/2;
            if(edge>=lo) {
                if(to[0]>=edge)to[0]=edge;
                else if(to[1]>=edge)to[1]=edge;
                else if(to[2]>=edge)to[2]=edge;
            }
        }
        if(behind<=2.5*pot)to[3]=hi;
        int prev=-1;
        for(int i=1;i<=4;++i){
            // Larger raises that nobody can match collapse to one action.
            auto target=std::clamp<long long>((std::min)(to[i-1],(long long)largest+price),lo,hi);
            if(target<hi && target-price>=.87*eff)target=std::clamp<long long>((long long)price+eff,lo,hi);
            if(target<=prev)continue;
            prev=int(target);
            move[i]=Action{Kind::Raise,prev};
            ok[i]=true;
        }
    }
};

inline Vector features(const Betting& s,const Path& p,const Cards& cards,const Menu& m,int panel) {
    Vector x{};
    std::copy(cards.x.begin(),cards.x.end(),x.begin());
    const int a=s.actor,btn=s.button(),pos=position(a,btn),live=int(s.live.count());
    int pre=0,post=0;
    const auto& t=p.st[s.street];
    const auto& o=p.st[0];
    const auto& prev=p.st[std::max(0,s.street-1)];
    const int eff=std::min(m.behind,m.largest);
    const unsigned actor=1u<<a;
    const auto where=[&](int k){return k<0?-.25f:position(k,btn)/8.f;};
    x[32+s.street]=1;
    x[36]=panel%3==1; x[37]=panel%3==2; x[38]=panel>=3;
    x[39]=m.call>0;
    x[40]=pos/8.f; x[41]=pos==6; x[42]=pos==7; x[43]=pos==8;
    x[44]=live/9.f; x[45]=live==2; x[46]=m.active/8.f; x[47]=m.allin>0;
    x[48]=m.remaining/8.f; x[49]=!m.remaining;
    x[50]=logratio(eff,m.pot)/4;
    x[51]=logratio(m.behind,300);
    x[52]=logratio(eff,300); x[53]=logratio(m.smallest,300);
    x[54]=logratio(m.pot,60)/3; x[55]=logratio(m.price,30)/3;
    x[56]=float(m.call)/m.pot; x[57]=float(m.call)/s.stack[a];
    x[58]=float(s.bet[a])/m.pot; x[59]=float(s.paid[a])/m.pot;
    x[60]=m.ok[1]; x[61]=m.closing; x[62]=float(m.cover)/8;
    x[63]=float(m.top_return)/m.pot;
    x[64]=t.raises/4.f; x[65]=t.flats/4.f; x[66]=t.checks/4.f;
    x[67]=!t.raises; x[68]=t.raises>=2; x[69]=t.flats>0;
    x[70]=where(t.last); x[71]=std::min(2.f,t.fraction);
    x[72]=bool(t.raised&actor); x[73]=bool(t.called&actor); x[74]=bool(t.checked&actor);
    x[75]=where(o.first); x[76]=where(o.last); x[77]=o.last==a;
    x[78]=o.raises/4.f; x[79]=o.flats/4.f;
    x[80]=prev.last==a; x[81]=prev.last==t.last && t.last>=0;
    x[82]=bool(prev.called&actor); x[83]=bool(prev.raised&actor);
    x[84]=prev.raises/4.f; x[85]=logratio(o.to,36)/3;
    x[86]=where(prev.last); x[87]=std::min(2.f,prev.fraction);
    for(int i=1;i<=4;++i)if(m.ok[i]){
        int to=m.move[i].to;
        x[87+i]=float(to-m.price)/m.pot;
        x[91+i]=float(to-s.bet[a])/s.stack[a];
        if(panel%3==2){
            long long gross=m.pot+2LL*(to-m.price);
            x[95+i]=gross>=100?100.f/gross:0;
        }
    }
    if(panel%3==2){
        x[100]=m.pot>=100; x[101]=m.pot>=100?100.f/m.pot:0;
        x[102]=clip((100-m.pot)*.02f,-1,1);
    }
    x[103]=cards.x[6]*cards.x[6];
    x[104]=bp::percentile(cards.id,live);
    x[105]=equity_ppm[cards.id][live-2]*1e-6;
    for(int i=0;i<9;++i)if(s.live[i]&&i!=a){
        pre+=position(i,btn)>pos;
        post+=s.bet[i]>=m.price&&s.bet[i]>0;
    }
    x[106]=pre/8.f; x[107]=post/8.f;
    x[108]=float(t.size?t.size:live)/9;
    x[109]=!m.behind; x[110]=m.active==1;
    x[111]=m.dominated;
    return x;
}
} // namespace wpk2
