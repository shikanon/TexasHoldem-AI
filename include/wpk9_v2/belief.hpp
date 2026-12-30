#pragma once
#include "wpk9_v2/bundle.hpp"
#include "wpk9_v2/policy.hpp"
#include <chrono>
#include <numeric>

namespace wpk2::look {
using Clock=std::chrono::steady_clock;
struct Deadline {
    Clock::time_point end;
    bool expired()const{return Clock::now()>=end;}
};
struct Frame { Betting state; Path path; Action move; };
using History=std::vector<Frame>;
using Prefixes=std::array<Board,4>;
using LogMass=std::array<double,2>;
inline uint64_t hash64(uint64_t x) {
    x=(x^(x>>30))*0xbf58476d1ce4e5b9ULL;
    x=(x^(x>>27))*0x94d049bb133111ebULL;
    return x^(x>>31);
}
inline double unit(uint64_t v){return double(hash64(v)>>11)*0x1p-53;}
struct Draws {
    uint64_t key;
    double get(){key+=0x9e3779b97f4a7c15ULL;return unit(key);}
};
inline uint64_t mask(Hand h) {return (1ull<<h[0])|(1ull<<h[1]);}
inline Prefixes public_prefixes(const Board& b) {
    Prefixes out;
    for(size_t n=3;n<=b.size();++n)out[n-2].assign(b.begin(),b.begin()+n);
    return out;
}

struct Deck {
    // Canonical suits make deterministic quadrature independent of hand card
    // order, flop order and suit labels, including equivalent empty suits.
    std::array<int,52> card;
    uint64_t occupied;
    explicit Deck(Hand h,const Board& board):occupied(mask(h)) {
        std::array<int,4> suits{0,1,2,3};
        std::array<uint64_t,4> key{};
        for(int c:h)key[c/13]|=1ull<<(39+c%13);
        for(size_t j=0;j<board.size();++j){
            int c=board[j];
            key[c/13]|=1ull<<((j<=2?26:j==3?13:0)+c%13);
            occupied|=1ull<<c;
        }
        std::stable_sort(suits.begin(),suits.end(),[&](int a,int b){return key[a]>key[b];});
        for(int i=0;i<52;++i)card[i]=suits[i/13]*13+i%13;
    }
};
// The two heads are a latent per-seat family. Multiplying evidence within
// each family before mixing allows actions on different streets to inform
// that family's posterior without access to a seat ID or a private history.
inline Probs predict(const Scores& logits,const Menu& m,int family) {
    Probs z{};
    std::copy_n(logits.begin()+6*family,6,z.begin());
    if(m.ok[0])return distribution(m,z,1);
    auto full=m;
    full.ok[0]=true; // the observation model also allows dominated calls
    return distribution(full,z,1);
}
inline LogMass evidence(const Scores& logits,const Menu& m,Action a,float offgrid) {
    Probs kernel{};
    if(a.kind==Kind::Raise){
        float norm=0;
        for(int k=1;k<actions;++k)if(m.ok[k]){
            const float dx=std::log((a.to-m.price+.10f*m.pot)/(m.move[k].to-m.price+.10f*m.pot));
            kernel[k]=std::exp(-4.5f*dx*dx);
            norm=std::max(norm,kernel[k]);
        }
        for(int k=1;k<actions;++k)if(m.ok[k])
            kernel[k]=offgrid+(1-offgrid)*kernel[k]/std::max(.0001f,norm);
    }else kernel[a.kind==Kind::Fold?fold:0]=1;
    LogMass out{};
    for(int j=0;j<2;++j){
        const auto p=predict(logits,m,j);
        double likelihood=std::inner_product(p.begin(),p.end(),kernel.begin(),0.);
        // Positive observation noise protects surprising off-policy actions.
        out[j]=std::log(.004+.992*likelihood);
    }
    return out;
}

struct Combo {
    Hand hand{};
    uint64_t bits=0;
    LogMass log{};
    double weight=0,field=0,cdf=0;
};
struct Range {
    int seat=-1;
    std::vector<Combo> combos;
    double effective=0,field=0;
    const Combo& sample(double u)const {
        auto it=std::upper_bound(combos.begin(),combos.end(),u,[](double v,const Combo& c){return v<c.cdf;});
        return it==combos.end()?combos.back():*it;
    }
    bool infer(int actor,const Bundle& model,const Deck& deck,const History& hist,
               const Prefixes& board,int panel,Deadline deadline) {
        seat=actor;
        combos.reserve(1326);
        for(int k=0;k<52;++k)for(int j=0;j<k;++j){
            Hand h{deck.card[j],deck.card[k]};
            if(!(mask(h)&deck.occupied))combos.push_back({h,mask(h)});
        }
        const auto& c=model.opt;
        std::vector<Cards> cards;
        cards.reserve(combos.size());
        int street=-1;
        for(const auto& f:hist)if(f.state.actor==actor) {
            const auto& s=f.state;
            const auto& p=f.path;
            Menu m(s,p,panel);
            std::array<bool,169> cached{};
            std::array<LogMass,169> pre;
            if(street!=s.street){street=s.street;cards.clear();}
            const auto& b=board[street];
            for(size_t i=0;i<combos.size();++i) {
                if((i&63)==0&&deadline.expired())return false;
                auto& h=combos[i];
                auto compute=[&](const Cards& v){
                    auto x=features(s,p,v,m,panel);
                    return evidence(model.likelihood.nets[0].eval(x),m,f.move,c.offgrid);
                };
                LogMass a;
                if(street==0){
                    int id=bp::hand_id(h.hand);
                    if(!cached[id]){
                        pre[id]=compute(Cards(h.hand,b));
                        cached[id]=true;
                    }
                    a=pre[id];
                }else{
                    if(cards.size()<=i)cards.emplace_back(h.hand,b);
                    a=compute(cards[i]);
                }
                for(int j=0;j<2;++j)h.log[j]+=c.tempering*a[j];
            }
        }
        const double prior=std::clamp(double(c.field),1e-10,1-1e-10);
        double top=-std::numeric_limits<double>::infinity();
        for(auto& h:combos) {
            h.log[0]+=std::log(prior);
            h.log[1]+=std::log1p(-prior);
            top=std::max({top,h.log[0],h.log[1]});
        }
        double total=0;
        for(auto& h:combos) {
            const double a=std::exp(h.log[0]-top),b=std::exp(h.log[1]-top);
            h.weight=a+b;
            h.field=h.weight>0?a/h.weight:prior;
            total+=h.weight;
        }
        double sum2=0,cdf=0;
        for(auto& h:combos) {
            h.weight/=total;
            sum2+=h.weight*h.weight;
            field+=h.field*h.weight;
            cdf+=h.weight;
            h.cdf=cdf;
        }
        combos.back().cdf=1;
        effective=1/sum2;
        return !deadline.expired();
    }
};
} // namespace wpk2::look
