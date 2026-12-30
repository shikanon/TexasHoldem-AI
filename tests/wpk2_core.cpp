#include "wpk9_v2/resolve.hpp"
#include <cassert>
#include <iomanip>
#include <iostream>

using namespace wpk2;
using namespace wpk2::look;
namespace {
void run_tests(const Bundle& net) {
    Start start{{600,600,600,600,600,600,600,600,600},Seats(511),8,3,6,3};
    Betting s(start);
    History history;
    Path path;
    auto act=[&](Action a){
        history.push_back({s,path,a});
        path.add(s,a);
        s.act(s.actor,a);
    };
    act({Kind::Raise,18});
    while(s.actor!=1)act({Kind::Fold});
    act({Kind::Call});act({Kind::Raise,42});
    assert(s.actor==2&&s.street==1&&s.pot==108);
    const Hand h{12,24};
    const Board b{38,19,0};
    auto view=Cards(h,b);
    auto m=Menu(s,path,0);
    assert(m.call==42&&m.pot==150);
    auto x=features(s,path,view,m,0);
    assert(x[32]==0&&x[33]==1&&x[39]==1);
    // Optional numerical parity check. The Python verifier computes the
    // exported network again using a different implementation.
    auto print=[](auto values){for(auto v:values)std::cout<<std::setprecision(10)<<v<<" ";std::cout<<"\n";};
    print(x);print(net.value.eval(x));print(net.likelihood.eval(x));
    Deck deck(h,b);
    auto prefixes=public_prefixes(b);
    auto time=[](){return Deadline{Clock::now()+std::chrono::seconds(5)};};
    Range uniform;
    assert(uniform.infer(3,net,deck,{},prefixes,0,time()));
    assert(uniform.combos.size()==1081);
    assert(std::abs(uniform.effective-1081)<1e-7);
    assert(std::abs(uniform.field-net.opt.field)<1e-7);
    Range posterior;
    assert(posterior.infer(1,net,deck,history,prefixes,0,time()));
    assert(posterior.effective>=1&&posterior.effective<1081);
    double mass=0;
    for(const auto& c:posterior.combos){
        assert(!(deck.occupied&c.bits)&&std::popcount(c.bits)==2);
        assert(c.field>=0&&c.field<=1&&c.weight>=0);
        mass+=c.weight;
        assert(std::abs(mass-c.cdf)<1e-10);
    }
    assert(std::abs(mass-1)<1e-12);
    // Inferred private hands and future boards must never reuse a card.
    std::vector<Range> ranges{posterior,uniform};
    Draws stream{371199};
    Study study;
    for(int it=0;it<10000;++it){
        World w;
        assert(w.sample(2,h,b,deck,ranges,stream,study));
        uint64_t used=0;
        for(int p=1;p<4;++p){
            assert(!(used&mask(w.hand[p])));
            used|=mask(w.hand[p]);
            assert(w.board[p].size()==size_t(p+2));
        }
        assert(w.board[1]==b&&w.hand[2]==h);
        for(int c:w.board[3]){
            assert(!(used&(1ull<<c)));
            used|=1ull<<c;
        }
        assert(std::popcount(used)==11);
    }
    assert(study.trials>10000);
    auto expired=Deadline{Clock::now()-std::chrono::seconds(1)};
    auto v=Advice(net.value,s,path,h,b,0),before=v;
    const auto status=polish(net,s,path,history,h,b,0,128,expired,v);
    assert(status.limited&&status.attempted&&!status.accepted);
    assert(before.scores==v.scores&&before.prob==v.prob);
    // With an all-in as the only obstacle at the river, a player's
    // expectation is the sum over 990 still-compatible physical hands.
    act({Kind::Call});act({Kind::Check});act({Kind::Check});act({Kind::Raise,537});
    assert(s.actor==2&&s.street==3);
    Board last{38,19,0,5,22};
    auto decision=Advice(net.value,s,path,h,last,0);
    auto result=polish(net,s,path,history,h,last,0,5408,time(),decision);
    assert(result.accepted&&result.enumerated&&result.samples==990);
    Range river;
    assert(river.infer(1,net,Deck(h,last),history,public_prefixes(last),0,time()));
    auto end=s;
    end.act(2,{Kind::Call});
    double ev=0;
    for(const auto& c:river.combos){
        Chips rank{};
        rank[2]=hu::rank7(h,last);rank[1]=hu::rank7(c.hand,last);
        ev+=c.weight*(settle(end,8,6,rules(0),rank).net[2]+s.paid[2]);
    }
    assert(std::abs(ev-result.mean[0]*decision.menu.scale)<.0002);
}
}
int main(int argc,char** argv){
    if(argc!=2)return 1;
    run_tests(Bundle(argv[1]));
    std::cout<<"PASS ranges, compatible draws, deadline rollback and river settlement\n";
}
