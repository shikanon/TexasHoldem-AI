#include "../tools/wpk9_context/continuation.hpp"
#include <cassert>
#include <iostream>

using namespace wpk2;
namespace {
using namespace wpk2::context;

void test_proposals(){
    // The first actor faced a bet. After a raise, a different opponent
    // cannot reraise. Explicit enumeration checks the four joint likelihoods
    // against a non-uniform sample split (5,5,5,4).
    const Probs facing{.5f,.125f,.125f,0,0,.25f};
    const Probs closed{.75f,0,0,0,0,.25f};
    const Probs free{.75f,.25f};
    for(int j=0;j<4;++j){
        Ratios r;
        // The forced root opportunity must have zero probability of folding
        // when checking is legal, even under the fold hypothesis.
        assert(r.draw(free,.99,j,0)==1);
        assert(r.rel[1]==r.rel[0]);
        assert(r.draw(closed,.99,j,.75)==fold);
        assert(r.rel[3]>0);
    }
    Ratios r;
    assert(r.draw(facing,.54,3,0)==1);
    assert(r.draw(closed,.81,3,.5)==fold);
    Scenarios truth{.125*.25, .125/1.25*.375/1.125, .125/1.5*.25/1.375, .25/1.25*.25};
    const auto w=r.balance(19);
    double q=(5*truth[0]+5*truth[1]+5*truth[2]+4*truth[3])/19;
    for(int j=0;j<4;++j)assert(std::abs(w[j]-truth[j]/q)<1e-12);
    for(int j=0;j<4;++j){
        std::array<int,6> counts{};
        for(int u=0;u<1200;++u)++counts[Ratios{}.draw(facing,(u+.5)/1200,j,0)];
        assert(counts[3]==0&&counts[4]==0&&counts[1]==counts[2]);
        // Class tilt by a factor of two, holding sizes fixed.
        assert(counts[fold]==(std::array{300,480,200,240})[j]);
        assert(counts[0]==(std::array{600,480,800,480})[j]);
    }
    Stress stable,adverse;
    for(int i=0;i<16;++i){
        stable.add({1,w},{1,w});
        adverse.add({1,{1,.5,1,1.5}},{});
    }
    assert(stable.deduction(16)==0);
    assert(adverse.deduction(16)==.125);
}

struct Node {
    Betting s;
    Path p;
    look::History frames;
    explicit Node(int rotation)
       :s(Start{{600,600,600,600,600,600,600,600,600},Seats(511),(8+rotation)%9,3,6,3}){
        act({Kind::Raise,18});
        for(int i=0;i<6;++i)act({Kind::Fold});
        assert(s.live.count()==3);
        act({Kind::Call});
    }
    void act(Action a){
        frames.push_back({s,p,a});
        p.add(s,a);
        s.act(s.actor,a);
    }
};

void test_rollout(){
    const look::Bundle model("versions/wpk9-v2/models/t7pd.wpk");
    const field::Table rivals(model);
    fusion::Strength trust{};
    const auto timer=look::Deadline{look::Clock::time_point::max()};
    const Hand hand{12,24};
    const Board flop{38,19,0};
    Probs reference{};
    for(int rot:{0,3}){
        Node n(rot);
        // The normal field path must be byte-identical when V3 is inactive.
        auto parity=[&](const Board& board,bool tilted){
            Advice a(model.value,n.s,n.p,hand,board,0),b=a;
            Trace diag;
            auto r=field::solve(model,rivals,n.s,n.p,n.frames,hand,board,67,timer,a);
            auto m=context::solve(model,rivals,n.s,n.p,n.frames,hand,board,67,timer,b,trust,&diag);
            assert(m.accepted&&r.accepted&&r.mean==m.mean&&r.error==m.error&&r.loss==m.loss);
            assert(r.samples==m.samples&&r.trials==m.trials&&a.scores==b.scores&&a.prob==b.prob);
            assert(diag.penalty==0&&diag.worlds==(tilted?67:0));
        };
        parity({},false);
        n.act({Kind::Call});
        n.act({Kind::Raise,42});
        assert(n.s.street==1&&n.s.live.count()==3&&n.s.call()==42&&n.s.can_raise());
        trust.fill(1);
        parity(flop,true);
        trust.fill(0);
        trust[(rot+2)%9]=.7;
        Advice a(model.value,n.s,n.p,hand,flop,0),b=a;
        Trace diag;
        auto stop=look::Deadline{look::Clock::time_point::min()};
        auto fail=context::solve(model,rivals,n.s,n.p,n.frames,hand,flop,67,stop,b,trust,&diag);
        assert(fail.attempted&&fail.limited&&!fail.accepted&&!diag.worlds&&a.prob==b.prob&&a.scores==b.scores);
        auto result=context::solve(model,rivals,n.s,n.p,n.frames,hand,flop,67,timer,b,trust,&diag);
        assert(result.accepted&&!result.limited&&result.samples==67&&diag.worlds==67);
        assert(diag.replies>=diag.raises&&diag.raises>=diag.reraises&&diag.reraises>0);
        assert(diag.penalty>=0&&std::isfinite(diag.penalty));
        assert(std::abs(std::accumulate(b.prob.begin(),b.prob.end(),0.)-1)<1e-6);
        if(rot==0){
            reference=b.prob;
            std::cout<<"multiway 67 worlds "<<diag.replies<<" replies "<<diag.reraises
                     <<" reraises, penalty "<<diag.penalty<<", "<<diag.elapsed_ms<<" ms\n";
        }else assert(reference==b.prob);
        n.act({Kind::Fold});
        assert(n.s.live.count()==2);
        parity(flop,false);
    }
}
} // namespace

int main(){
    test_proposals();
    test_rollout();
    std::cout<<"PASS path likelihoods, sensitivity, seat rotation, deadline and field parity\n";
}
