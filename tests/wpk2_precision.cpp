#include "wpk9_precision/close.hpp"

#include <cassert>
#include <iomanip>
#include <iostream>
#include <map>

using namespace wpk2;
namespace {
using namespace wpk2::equity;
constexpr auto unlimited=look::Deadline{look::Clock::time_point::max()};
Hand cards(const char* text) {
    return {hu::card({text,2}),hu::card({text+2,2})};
}
// Different implementation for the audit: consider all 21 five-card
// subsets, and traverse board indexes in decreasing order.
int slow(Hand h,const Board& b){
    int best=-1;
    std::array<int,7> all{b[0],b[1],b[2],b[3],b[4],h[0],h[1]};
    for(int i=2;i<5;++i)for(int j=1;j<i;++j)for(int k=0;k<j;++k){
        std::array<int,5> five{};
        // Keep the three low indexes, then two higher indexes.
        for(int a=i+1;a<6;++a)for(int d=a+1;d<7;++d){
            five={all[k],all[j],all[i],all[a],all[d]};
            best=std::max(best,hu::rank5(five));
        }
    }
    return best;
}
std::array<uint32_t,3> oracle(Hand h,Hand v,Board b,bool full){
    std::bitset<52> seen(look::mask(h)|look::mask(v));
    for(int c:b)seen.set(c);
    std::array<uint32_t,3> t{};
    auto visit=[&](auto& self,int limit)->void{
        if(b.size()==5){
            auto score=full?slow:hu::rank7;
            auto x=score(h,b),y=score(v,b);
            ++t[1+(x>y)-(x<y)];
            return;
        }
        for(int i=limit-1;i>=0;--i)if(!seen[i]){
            b.push_back(i);self(self,i);b.pop_back();
        }
    };
    visit(visit,52);
    return t;
}
void verify(const Table& table,bool full){
    std::map<uint32_t,int> used;
    uint64_t matches=0,wins=0,losses=0,ties=0;
    for(int i=0;i<51;++i)for(int j=i+1;j<52;++j)
    for(int k=i+1;k<51;++k)if(k!=j)for(int l=k+1;l<52;++l)if(l!=j){
        Hand h{i,j},v{k,l};
        auto w=table.get(h,v),r=table.get(v,h);
        ++used[canonical(h,v).number];
        assert(w.tie==r.tie&&w.lost()==r.win);
        assert(w==table.get({j,i},{l,k}));
        matches+=2;
        wins+=w.win+r.win;
        losses+=w.lost()+r.lost();
        ties+=w.tie+r.tie;
    }
    assert(used.size()==classes&&matches==1624350);
    for(auto [k,n]:used)assert(24%n==0);
    assert(wins==losses&&wins+losses+ties==matches*boards);
    auto h=cards("AsAh"),v=cards("KsKd");
    for(const auto& test:{"AsAhKsKd","7c2d6h5h","AcJcKcQd","AdThAhTd"}){
        auto a=cards(test),d=cards(test+4);
        auto count=table.get(a,d);
        auto ref=oracle(a,d,{},full);
        assert(count.win==ref[2]&&count.tie==ref[1]&&count.lost()==ref[0]);
    }
    Board flop{hu::card("2c"),hu::card("Tc"),hu::card("Js")};
    assert(flop_outcomes(h,v,flop)==oracle(h,v,flop,true));
    auto uniform=[&](const Board& b){
        look::Range range;
        uint64_t busy=look::mask(h);
        for(int i:b)busy|=1ull<<i;
        for(int i=0;i<52;++i)if(!(busy>>i&1))for(int j=0;j<i;++j)if(!(busy>>j&1)){
            auto& c=range.combos.emplace_back();
            c.hand={i,j}; c.bits=look::mask(c.hand);
        }
        for(auto& c:range.combos)c.weight=1./range.combos.size();
        Integration stats;
        assert(!integrate(table,h,b,range,{look::Clock::time_point::min()},stats));
        assert(stats.holdings==0);
        assert(integrate(table,h,b,range,unlimited,stats));
        auto p=stats.probability;
        assert(stats.boards_evaluated==(b.empty()?uint64_t(1225)*boards:1081*990));
        return p[2]+p[1]*.5;
    };
    const double pre=uniform({}),post=uniform(flop);
    assert(pre>.85&&pre<.86&&post>0&&post<1);
    std::cout<<"PASS "<<matches<<" ordered matchups, "<<used.size()<<" classes, "
        <<std::setprecision(12)<<"AA vs uniform "<<pre<<", flop "<<post<<'\n';
}
}
int main(int argc,char** argv){
    assert(argc==2||argc==3);
    verify(equity::Table(argv[1]),argc==3&&std::string(argv[2])=="--full");
}
