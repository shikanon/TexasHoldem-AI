#pragma once
// Sum-product updates on a complete graph. A variable is a two-card hand.
// An edge factor excludes intersecting pairs. Only public information and
// one seat's private hand enter the input ranges. This is exact for two
// opponents and an approximation once the factor graph contains a cycle.
#include "wpk9_v2/belief.hpp"

namespace wpk2::blockers {
using namespace look;
using Mass=std::vector<double>;
using Marginal=std::array<double,52>;
inline void require(bool x){
    if(!x)throw std::runtime_error("invalid card exclusion input");
}

struct Projection {
    Mass focus;
    Marginal next{};
    double residual=0;
    int clipped=0;
};
inline Projection solve(const std::vector<const Range*>& ranges,uint64_t visible,int rounds=6) {
    // The first entry is the seat being scored. Canonical pair ordering
    // must be identical for all input ranges, including the folded seats.
    const int n=int(ranges.size());
    require(n>=1&&n<=8&&rounds>=1&&rounds<=32);
    const auto& combos=ranges.front()->combos;
    const int k=int(combos.size());
    const int remaining=52-__builtin_popcountll(visible);
    require(k==remaining*(remaining-1)/2&&remaining>2*n);
    for(const auto* r:ranges) {
        require(int(r->combos.size())==k);
        double total=0;
        for(int b=0;b<k;++b){
            const auto& c=r->combos[b];
            require(c.bits==combos[b].bits&&!(c.bits&visible)&&c.bits==mask(c.hand)&&
                    c.weight>=0&&std::isfinite(c.weight));
            total+=c.weight;
        }
        require(std::abs(total-1)<1.e-8);
    }
    // arc(i,j) sends from i to j. Leave out the incoming message from j
    // before projecting to j. Sum masses per card to avoid quadratic work
    // in the number of pairs. Add the pair back once by inclusion/exclusion.
    auto arc=[n](int i,int j){return n*i+j;};
    std::vector<Mass> cur(n*n,Mass(k,1.)),next=cur;
    Mass product(k),last(k);
    auto belief=[&](int i){
        for(int b=0;b<k;++b)product[b]=ranges[i]->combos[b].weight;
        for(int j=0;j<n;++j)if(j!=i){
            const auto& z=cur[arc(j,i)];
            for(int b=0;b<k;++b)product[b]*=z[b];
        }
        double total=std::accumulate(product.begin(),product.end(),0.);
        require(total>0&&std::isfinite(total));
        for(auto& v:product)v/=total;
    };
    for(int step=0;step<rounds;++step){
        for(int i=0;i<n;++i){
            belief(i);
            if(i==0&&step==rounds-1)last=product;
            for(int j=0;j<n;++j)if(j!=i){
                const auto& removed=cur[arc(j,i)];
                auto& out=next[arc(i,j)];
                Marginal single{};
                double sum=0;
                for(int b=0;b<k;++b){
                    const auto [a,c]=combos[b].hand;
                    double v=product[b]/removed[b];
                    out[b]=v;
                    sum+=v;
                    single[a]+=v;
                    single[c]+=v;
                }
                require(sum>0);
                for(int b=0;b<k;++b){
                    const auto [a,c]=combos[b].hand;
                    out[b]=std::clamp(1.-(single[a]+single[c]-out[b])/sum,1.e-14,1.);
                }
            }
        }
        next.swap(cur);
    }
    Projection result;
    for(int a=0;a<52;++a)result.next[a]=(visible&(1ULL<<a))?0.:1.;
    for(int i=0;i<n;++i){
        belief(i);
        if(!i){
            result.focus=product;
            for(int b=0;b<k;++b)result.residual+=.5*std::abs(product[b]-last[b]);
        }
        for(int b=0;b<k;++b){
            const auto [a,c]=combos[b].hand;
            result.next[a]-=product[b];
            result.next[c]-=product[b];
        }
    }
    double sum=0;
    for(auto& v:result.next){
        if(v<0){v=0;++result.clipped;}
        sum+=v;
    }
    require(sum>0);
    for(auto& v:result.next)v/=sum;
    return result;
}
} // namespace wpk2::blockers
