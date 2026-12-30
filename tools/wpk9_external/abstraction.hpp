#pragma once
#include "multi/settlement.hpp"
#include <algorithm>
#include <array>
#include <numeric>
#include <random>
#include <fstream>
#include <sstream>
#include <cmath>
#include <memory>
#include <stdexcept>
namespace independent {
using namespace multi;
using hu::Action;
using hu::Kind;
using hu::Hand;
using hu::Board;
using Bins=std::array<int,169>;
inline const Fees fees{FeeMode::FlopOnly,Rounding::Floor,Allocation::Proportional};
inline void check(bool ok, const char* msg) {if(!ok)throw std::invalid_argument(msg);}

inline int id(Hand h) {
    int i=h[0]%13,j=h[1]%13;
    if((i<j)==(h[0]/13==h[1]/13))std::swap(i,j);
    return 13*i+j;
}
// A deterministic approximate share of a showdown against n random opponents.
// No other hole cards, future board cards, or deck are passed to this function.
inline double equity(Hand h, Board b, int n, int samples) {
    if(h[0]>h[1])std::swap(h[0],h[1]);
    int revealed=b.size();
    std::sort(b.begin(), b.end());
    std::uint64_t seed=79031293, mask=0;
    auto use=[&](int c){seed=seed*53+c+1;mask|=1ull<<c;};
    for(int c:h)use(c);
    for(int c:b)use(c);
    std::mt19937_64 gen(seed);
    std::array<int,52> deck;
    int m=0;
    for(int i=0;i<52;++i)if(!(mask>>i&1))deck[m++]=i;
    b.resize(5);
    double sum=0;
    const int rest=5-revealed;
    for(int t=0;t<samples;++t){
        for(int i=0;i<rest+2*n;++i)
            std::swap(deck[i],deck[i+std::uniform_int_distribution<int>(0,m-1-i)(gen)]);
        std::copy_n(deck.begin(),rest,b.begin()+revealed);
        int mine=hu::rank7(h,b),tied=1;
        for(int i=rest;i<rest+2*n;i+=2){
            int other=hu::rank7({deck[i],deck[i+1]},b);
            if(other>mine){tied=0;break;}
            if(other==mine)++tied;
        }
        if(tied)sum+=1./tied;
    }
    return sum/samples;
}
// Preflop ranks come from these simulations only, independently of WPK9.
inline Bins preflop(bool wide) {
    std::array<double,169> shares{};
    for(int i=0;i<169;i++)
        shares[i]=equity({i/13,i%13+(i/13>i%13?0:13)},{},wide?5:3,20000);
    Bins bins;
    for(int i=0;i<169;++i){
        int n=0;
        for(int j=0;j<169;++j)if(shares[j]<shares[i])n+=j/13==j%13?6:j/13>j%13?4:12;
        constexpr double cuts[]={.18,.34,.48,.60,.70,.78,.85,.91,.955,.982};
        constexpr double wide_cuts[]={.12,.24,.36,.48,.58,.66,.74,.80,.85,.89,.92,.95,.975,.99};
        if(wide)bins[i]=std::upper_bound(std::begin(wide_cuts),std::end(wide_cuts),n/1326.)-std::begin(wide_cuts);
        else bins[i]=std::upper_bound(std::begin(cuts),std::end(cuts),n/1326.)-std::begin(cuts);
    }
    return bins;
}
inline int bucket(Hand h,const Board& board,const Bins& pre,bool wide) {
    if(board.empty())return pre[id(h)];
    if(wide){
        const auto multi=equity(h,board,2,64);
        constexpr double cut[]={.04,.08,.13,.18,.23,.28,.34,.40,.47,.55,.65,.75,.85,.94};
        return std::upper_bound(std::begin(cut),std::end(cut),multi)-std::begin(cut);
    }
    const auto share=equity(h,board,1,48);
    constexpr double cuts[]={.2,.3,.4,.5,.6,.69,.76,.83,.89,.95};
    return std::upper_bound(std::begin(cuts),std::end(cuts),share)-std::begin(cuts);
}
inline Action action(const Betting& b,int code,bool wide) {
    if(code==0)return {Kind::Fold};
    if(code==1)return {b.call()?Kind::Call:Kind::Check};
    check(code>=2&&code<=(wide?4:2)&&b.can_raise(),"bad abstract action");
    if(code==4)return {Kind::Raise,b.max_to()};
    // Twelfths of the pot after calling. All-in is a separate action.
    constexpr int sizes[4][2]={{4,9},{4,9},{6,12},{6,18}};
    long long fraction=wide?sizes[b.street][code-2]:8;
    long long target=b.bet[b.actor]+b.call()+fraction*(b.pot+0LL+b.call())/12;
    return {Kind::Raise,int(std::clamp<long long>(target,b.min_to(),b.max_to()))};
}
inline std::vector<int> options(const Betting& b,int raises,bool wide) {
    std::vector<int> v;
    if(b.call()>0)v.push_back(0);
    v.push_back(1);
    if(raises<(wide?3:2)&&b.can_raise()){
        // Keep the all-in label when a non-all-in size reaches the cap.
        if(!wide)v.push_back(2);
        else {
            int last=-1;
            for(int code:{2,3}){
                int t=action(b,code,wide).to;
                if(t!=last&&t<b.max_to())v.push_back(code);
                last=t;
            }
            v.push_back(4);
        }
    }
    return v;
}
inline int info(const Betting& b,int raises,int strength,bool wide) {
    int live=int(b.live.count());
    int pos=(b.actor+9-b.button())%9;
    if(wide){
        int group=b.street ? (live<=2?0:live==3?1:live<=5?2:3) : pos;
        int pressure=b.call()==0?0:5LL*b.call()<b.pot?1:2LL*b.call()<b.pot?2:3;
        int mask=0;
        for(int move:options(b,raises,true))if(move>=2)mask|=1<<(move-2);
        return ((((b.street*9+group)*4+std::min(raises,3))*4+pressure)*8+mask)*15+strength;
    }
    // Pool nearby positions before the flop and use field sizes postflop.
    int group=b.street ? (live<=2?0:live<=4?1:2) :
          (pos==1?0:pos==2?1:pos>=3&&pos<=5?2:pos>=6&&pos<=7?3:4);
    int pressure=b.call()==0?0:(3LL*b.call()<b.pot?1:2);
    return ((((b.street*5+group)*3+std::min(raises,2))*3+pressure)*2+
             int(raises<2 && b.can_raise()))*11+strength;
}
inline void advance(Betting& b,int& raises,Action a) {
    int prev=b.street;
    b.act(b.actor,a);
    raises=b.street!=prev?0:raises+int(a.kind==Kind::Raise);
}
}
