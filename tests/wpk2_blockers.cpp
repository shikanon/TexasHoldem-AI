#include "wpk9_blockers/cavity.hpp"
#include <iostream>

namespace {
using namespace wpk2;
using namespace wpk2::look;
using namespace wpk2::blockers;

Range artificial(int n,int bias){
    Range out;
    double sum=0;
    for(int y=0;y<n;++y)for(int x=0;x<y;++x){
        Combo z{};
        z.hand={x,y};
        z.bits=mask(z.hand);
        z.weight=bias?std::pow(1.+((bias*x+y)%13),2.):1.;
        sum+=z.weight;
        out.combos.push_back(z);
    }
    for(auto& z:out.combos)z.weight/=sum;
    return out;
}
void exact(int n){
    const auto a=artificial(n,3),b=artificial(n,7);
    const uint64_t unavailable=(1ull<<52)-(1ull<<n);
    const int m=int(a.combos.size());
    Mass expected(m);
    Marginal next{};
    double total=0;
    for(int i=0;i<m;++i)for(const auto& w:b.combos){
        const auto& x=a.combos[i];
        if(x.bits&w.bits)continue;
        double mass=x.weight*w.weight;
        expected[i]+=mass;
        total+=mass;
        for(int c=0;c<n;++c)if(!((x.bits|w.bits)&(1ull<<c)))next[c]+=mass/(n-4);
    }
    auto r=solve({&a,&b},unavailable);
    for(int i=0;i<m;++i)require(std::abs(expected[i]/total-r.focus[i])<1.e-11);
    for(int i=0;i<52;++i)require(std::abs(next[i]/total-r.next[i])<1.e-11);
    require(r.clipped==0&&r.residual<1.e-10);
}
}
int main(){
    for(int n:{7,12,18,46})exact(n);
    const auto u=artificial(50,0);
    std::vector<const Range*> table;
    for(int n=1;n<=8;++n){
        table.push_back(&u);
        const auto z=solve(table,3ull<<50);
        for(double x:z.focus)require(std::abs(x-1./1225)<1.e-12);
        for(int i=0;i<52;++i)require(std::abs(z.next[i]-(i<50?.02:0.))<1.e-12);
        require(z.clipped==0&&z.residual<1.e-10);
    }
    auto a=artificial(50,11),b=artificial(50,3);
    auto r=solve({&a,&b,&u,&a,&a,&b,&u,&b},3ull<<50);
    auto t=solve({&a,&u,&u,&b,&a,&b,&b,&a},3ull<<50);
    for(size_t k=0;k<r.focus.size();++k)require(std::abs(r.focus[k]-t.focus[k])<1.e-12);
    for(int i=0;i<52;++i)require(std::abs(r.next[i]-t.next[i])<1.e-12);
    bool rejected=false;
    try{
        std::swap(b.combos[0],b.combos[1]);
        solve({&a,&b},3ull<<50);
    }catch(...){rejected=true;}
    require(rejected);
    std::cout<<"PASS card exclusion, 4 exact references, 8 uniform tables, seat ordering and bad index\n";
}
