#pragma once
// Exact made-hand order against all board-compatible pairs in O(13^2).
// Multiplicity per rank pair is split by whether a card can make a flush.
// Only one suit on a Hold'em board can have at least three cards.
#include "multi/blueprint.hpp"
#include <algorithm>
#include <array>
#include <bit>
#include <cmath>
#include <stdexcept>

namespace wpk2 {
using hu::Board;
using hu::Hand;
using hu::Action;
using hu::Kind;
using namespace multi;

inline int top(unsigned mask) { return int(std::bit_width(mask))-1; }
inline unsigned drop(unsigned mask) { return mask ^ std::bit_floor(mask); }
inline int straight(unsigned mask) {
    // rank bits 0..12, wheel wraps to a virtual low ace.
    mask=(mask<<1)|(mask>>12);
    unsigned adjacent=mask&(mask<<1);
    return top(adjacent&(adjacent<<2)&(mask<<4));
}
inline int kick(unsigned mask,int n,int shift) {
    int k=0;
    for(int i=0;i<n;++i,shift-=4) {
        k|=(top(mask)+2)<<shift;
        mask=drop(mask);
    }
    return k;
}
struct Ranks {
    unsigned one=0,two=0,three=0,four=0;
    void add(int r) {
        const unsigned b=1u<<r;
        four|=three&b; three|=two&b; two|=one&b; one|=b;
    }
    int high() const {
        auto score=[](int cat,unsigned a) {return (cat<<20)|((top(a)+2)<<16);};
        if(four)return score(7,four)|kick(one^four,1,12);
        if(three && drop(two))return score(6,three)|kick(two^std::bit_floor(three),1,12);
        int st=straight(one);
        if(st>0)return (4<<20)|((st+1)<<16);
        if(three)return score(3,three)|kick(one^three,2,12);
        if(drop(two)) {
            unsigned a=std::bit_floor(two),b=std::bit_floor(two^a);
            return score(2,a)|kick(b,1,12)|kick(one^a^b,1,8);
        }
        if(two)return score(1,two)|kick(one^two,3,12);
        return kick(one,5,16);
    }
};
inline int flush_score(unsigned suit) {
    const int st=straight(suit);
    return st>0 ? ((8<<20)|((st+1)<<16)) : ((5<<20)|kick(suit,5,16));
}

struct Strength {
    int win=0,tie=0,lose=0;
    double premium=0;
    double share() const {return (win+.5*tie)/(win+tie+lose);}
};
inline Strength ordering(const Board& board,Hand hand,int rank) {
    Ranks ranks;
    unsigned suits[4]{};
    int available[13];
    std::fill_n(available,13,4);
    for(int c:board){
        ranks.add(c%13);
        suits[c/13]|=1u<<(c%13);
        --available[c%13];
    }
    for(int c:hand)--available[c%13];
    int flush=-1;
    for(int i=0;i<4;++i)if(std::popcount(suits[i])>=3)flush=i;
    unsigned suited=flush<0?0:suits[flush],blocked=suited;
    for(int c:hand)if(c/13==flush)blocked|=1u<<(c%13);
    Strength out;
    double wt=0;
    for(int a=0;a<13;++a)if(available[a]){
        Ranks base=ranks; base.add(a);
        for(int b=0;b<=a;++b)if(available[b]){
            int count=a==b ? available[a]*(available[a]-1)/2 : available[a]*available[b];
            if(!count)continue;
            auto both=base; both.add(b);
            const int ordinary=both.high();
            // Separate projection under a stronger, blocker-adjusted preflop
            // range. Weight off-suit/suited by their prior combo multiplicity.
            const int id=b*13+a;
            const double pct=.75*bp::percentile(id,4)+.25*bp::percentile(a*13+b,4);
            const double w=.03+std::clamp((pct-.70)*5,0.,1.);
            auto record=[&](int n,int score){
                if(score<rank)out.win+=n;
                else if(score==rank)out.tie+=n;
                else out.lose+=n;
                wt+=n*w;
                if(score<=rank)out.premium+=n*w*(score==rank?.5:1.);
            };
            if(flush>=0){
                bool x=!(blocked&(1u<<a)),y=!(blocked&(1u<<b));
                if(a==b)y=false;
                int nxy=x&&y;
                int nx=x*(available[b]-int(a==b))-nxy;
                int ny=y*available[a]-nxy;
                auto test=[&](int n,unsigned added){
                    if(n && std::popcount(suited|added)>=5) {
                        record(n,flush_score(suited|added));
                        count-=n;
                    }
                };
                test(nxy,(1u<<a)|(1u<<b));
                test(nx,1u<<a);
                test(ny,1u<<b);
                test(count,0);
            }
            record(count,ordinary);
        }
    }
    out.premium/=wt;
    return out;
}

struct Cards {
    // The player view is suit-invariant. No hidden runout enters this API.
    std::array<float,32> x{};
    int id=0,rank=0;
    Strength made{};
    Cards()=default;
    Cards(Hand h,const Board& b) {
        const int a=std::max(h[0]%13,h[1]%13),d=std::min(h[0]%13,h[1]%13);
        id=bp::hand_id(h);
        x[0]=a/12.f; x[1]=d/12.f; x[2]=a==d;
        x[3]=h[0]/13==h[1]/13; x[4]=a==12;
        x[5]=std::min(a-d,a==12?d+1:12)/6.f;
        x[6]=bp::percentile(id,2); x[7]=bp::percentile(id,6);
        x[8]=equity_ppm[id][0]*1e-6; x[9]=equity_ppm[id][7]*1e-6;
        if(b.empty()){
            x[10]=std::sqrt(std::max(0.,1.-bp::percentile(id,3)));
            x[11]=float(std::max(0.,(bp::percentile(id,3)-.9)*10));
            x[12]=double(equity_ppm[id][3])*1e-6;
            x[13]=a==d && a>=9; x[14]=d>=8;
            return;
        }
        Ranks r;
        unsigned suits[4]{},own[4]{};
        for(int c:b){r.add(c%13);suits[c/13]|=1u<<(c%13);}
        unsigned table=r.one;
        const int high=top(table);
        x[15]=bool(r.two); x[16]=bool(r.three);
        x[17]=high/12.f;
        x[18]=std::popcount(table>>8)/5.f;
        x[19]=(a==d&&a>high);
        x[20]=a==high||d==high;
        x[21]=((a>high)+(d>high))*.5f;
        for(int c:h){r.add(c%13);own[c/13]|=1u<<(c%13);}
        rank=r.high();
        for(int i=0;i<4;++i){
            unsigned u=suits[i]|own[i];
            int n=std::popcount(suits[i]);
            x[22]=std::max(x[22],n/5.f);
            if(std::popcount(u)>=5)rank=flush_score(u);
            if(!own[i]||n<1)continue;
            bool ace=own[i]&std::bit_floor(8191u^suits[i]);
            if(n>=2&&ace)x[23]=1;
            if(b.size()<5&&std::popcount(u)==4){x[24]=1;x[25]=ace;}
            if(b.size()==3&&std::popcount(u)==3)x[26]=1;
        }
        unsigned need=0;
        int texture=0;
        for(int i=-1;i<=8;++i){
            unsigned line=i<0?0x100fu:31u<<i;
            texture=std::max(texture,std::popcount(line&table));
            if((line&~table&r.one)&&std::has_single_bit(line&~r.one))need|=line&~r.one;
        }
        if(b.size()<5 && (rank>>20)<4)x[27]=std::min(3,std::popcount(need))*.5f;
        x[28]=texture/5.f;
        x[29]=float((rank>>16)&15)/14;
        x[30]=float((rank>>12)&15)/14;
        x[31]=float(rank>>20)/8;
        made=ordering(b,h,rank);
        x[10]=made.share(); x[11]=std::sqrt(1.-made.share());
        x[12]=made.premium;
        x[13]=made.lose==0;
        x[14]=double(made.tie)/(made.win+made.tie+made.lose);
    }
};
} // namespace wpk2
