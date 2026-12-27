#include "multi/continuation.hpp"

#include <iostream>
#include <limits>

namespace {
using namespace multi;
void check(bool ok, const char* why) {
    if (!ok) throw std::runtime_error(why);
}
void near(double a, double b) {
    check(std::isfinite(a) && std::abs(a-b)<1e-9,"unexpected continuation quote");
}
template<class F> void invalid(F&& f) {
    try { f(); } catch (const std::invalid_argument&) { return; }
    throw std::runtime_error("invalid view accepted");
}
auto uniform=[](int,hu::Hand){return 1.;};
constexpr Fees main_first{FeeMode::Fixed100,Rounding::Floor,Allocation::MainFirst};

void samples() {
    const hu::Hand own{hu::card("Ts"),hu::card("Js")};
    const auto board=hu::parse_cards("QsKsAs");
    const Seats live(511u);
    hu::Rng rng(29);
    std::uint64_t known=0;
    for (int c:own) known|=1ULL<<c;
    for (int c:board) known|=1ULL<<c;
    std::uint64_t used=0;
    int calls=0;
    auto sampler=[&](int seat,hu::Hand h) {
        check(seat!=2 && h[0]<h[1],"invalid seat or combo");
        if (!(calls%8)) used=known;
        for (auto c:h) {
            check(!(used&(1ULL<<c)),"card reused");
            used|=1ULL<<c;
        }
        ++calls;
        return 1.;
    };
    const auto v=continuation_view(own,board,2,live,rng,sampler);
    check(calls==8*Continuation::trials && !v.fallback,"incomplete field");
    near(v.ess,Continuation::trials);
    near(v.adjusted_ess,Continuation::trials);
    for (const auto& row:v.draws) {
        near(row.mass,1./Continuation::trials);
        check(!row.ahead && !row.tied,"a royal flush lost");
    }
    for (int positive:{0,1}) {
        int trial=0;
        const auto zero=continuation_view(own,board,2,live,rng,[&](int seat,hu::Hand) {
            return seat==0 && trial++>=positive ? 0. : 1.;
        });
        check(zero.fallback && zero.unsupported==!positive && !zero.tempered,"missing low-support guard");
        near(zero.ess,positive);
        for (const auto& row:zero.draws) near(row.mass,1./Continuation::trials);
    }
    int index=0;
    const auto tilted=continuation_view(own,board,2,live,rng,[&](int seat,hu::Hand) {
        return seat==0 && !index++ ? 1296. : 1.;
    });
    check(tilted.ess<2 && tilted.tempered && !tilted.fallback,"missing adaptive tempering");
    near(tilted.draws[0].mass,6./17);
    near(tilted.adjusted_ess,17.*17/47);
    index=0;
    const auto sparse=continuation_view(own,board,2,live,rng,[&](int seat,hu::Hand) {
        return seat==0 && index++>=2 ? 0. : 1.;
    });
    check(sparse.tempered && !sparse.fallback && sparse.draws[0].mass>sparse.draws[2].mass,
          "discarded supported range");
    double total=0, squared=0;
    for (const auto& row:sparse.draws) {
        total+=row.mass;
        squared+=row.mass*row.mass;
    }
    near(total,1.);
    near(1./squared,4.);
    near(sparse.adjusted_ess,4.);
    for (auto w:{-1.,std::numeric_limits<double>::quiet_NaN(),2000.})
        invalid([&]{continuation_view(own,board,2,live,rng,[w](int,hu::Hand){return w;});});
    invalid([&]{continuation_view(own,board,2,Seats(3),rng,uniform);});
    invalid([&]{continuation_view({own[0],own[0]},board,2,live,rng,uniform);});
    invalid([&]{continuation_view({own[0],board[0]},board,2,live,rng,uniform);});
    invalid([&]{continuation_view(own,{},2,live,rng,uniform);});
}

void weighting() {
    Start start{{}, {},8,3,6,3};
    start.dealt.set();
    start.stack.fill(600);
    Betting s(start);
    for (auto a:{"f","f","f","f","f","f","f","c","x","x","x","x","x"})
        s.act(s.actor,hu::parse_action(a));
    check(s.actor==0 && s.street==3,"wrong river fixture");
    const hu::Hand hero{hu::card("Kh"),hu::card("Kd")};
    const auto public_board=hu::parse_cards("As2d3h7c8s");
    double delta=0;
    for (int i=0;i<48;++i) {
        hu::Rng a(i),b(i);
        const auto random=continuation_view(hero,public_board,0,s.live,a,uniform);
        const auto tilted=continuation_view(hero,public_board,0,s.live,b,[](int,hu::Hand h){
            return h[0]%13==12 || h[1]%13==12 ? 5. : 1.;
        });
        for (int k=0;k<Continuation::trials;++k)
            check(random.draws[k].ahead==tilted.draws[k].ahead,"proposal depends on weight");
        delta+=continuation_quote(s,random,main_first).share-continuation_quote(s,tilted,main_first).share;
    }
    check(delta>48*.08,"overweighting aces did not lower king equity");

    hu::Rng rng(91);
    auto v=continuation_view(hero,public_board,0,s.live,rng,uniform);
    for (int i=0;i<v.trials;++i) {
        auto& d=v.draws[i];
        d.ahead=d.connected=i<v.trials/2 ? 2 : 0;
        d.tied=0;
    }
    near(continuation_quote(s,v,main_first).share,.5);
    s.act(0,{hu::Kind::Check});
    invalid([&]{continuation_quote(s,v,main_first);});
    s.act(1,{hu::Kind::Raise,7});
    near(continuation_quote(s,v,main_first).share,1./(2.+7./(s.pot+7)));
}

// Exercise actual eligibility, ties, odd-chip order and largest remainders
// against the independent terminal ledger, including inaccessible side pots.
int compare(Betting s) {
    const int hero=s.actor;
    Betting end=s;
    end.act(hero,{hu::Kind::Call});
    while (!end.done()) {
        check(!end.call(),"unresolved wager");
        end.act(end.actor,{hu::Kind::Check});
    }
    Continuation v{};
    v.actor=hero;
    v.live=s.live;
    v.street=s.street;
    int cases=0, configurations=1;
    for (std::size_t j=1;j<s.live.count();++j) configurations*=3;
    for (int index=0;index<configurations;++index) {
        Chips ranks{};
        ranks[hero]=1;
        int t=index;
        Continuation::Outcome row;
        row.mass=1./Continuation::trials;
        for (int seat=0;seat<max_seats;++seat) if (seat!=hero && s.live[seat]) {
            ranks[seat]=t%3;
            t/=3;
            if (ranks[seat]>1) row.ahead|=1u<<seat;
            if (ranks[seat]==1) row.tied|=1u<<seat;
        }
        v.draws.fill(row);
        for (auto mode:{FeeMode::Fixed100,FeeMode::EveryHand,FeeMode::FlopOnly})
        for (auto cost:{Allocation::MainFirst,Allocation::Proportional})
        for (auto rounding:{Rounding::Floor,Rounding::Nearest,Rounding::Ceil}) {
            const Fees fees{mode,rounding,cost};
            const auto ledger=settle(end,end.button(),end.big_blind(),fees,ranks);
            int available=0;
            double fair=0.;
            for (const auto& layer:ledger.pots) if (layer.eligible[hero]) {
                available+=layer.gross-layer.fee;
                fair+=double(layer.gross-layer.fee)/layer.eligible.count();
            }
            const auto q=continuation_quote(s,v,fees);
            near(q.available,available);
            near(q.available*q.share,ledger.won[hero]);
            near(q.available*q.fair,fair);
            near(q.price,available ? double(s.call())/available : 2.);
            ++cases;
        }
    }
    return cases;
}

int costs() {
    Start start{{10,10,10,600,600,600,600,600,600},{},8,3,6,3};
    start.dealt.set();
    Betting side(start);
    for (auto a:{"c","c","c","f","f","f","f","c","x","r1","c","c","r18","c","r18"})
        side.act(side.actor,hu::parse_action(a));
    int result=compare(side);
    for (int hero:{26,33,600}) {
        start.stack.fill(600);
        start.stack[1]=hero;
        start.stack[2]=start.stack[8]=33;
        Betting s(start);
        for (auto a:{"r12","f","f","f","f","f","c","f","c","x","x","x","x","x","x","x","r18","c"})
            s.act(s.actor,hu::parse_action(a));
        result+=compare(s);
        if (hero==600) {
            hu::Rng rng(17);
            auto v=continuation_view({0,1},hu::parse_cards("TsJsQsKsAs"),1,s.live,rng,uniform);
            near(continuation_quote(s,v,main_first).share,7./20);
        }
    }
    return result;
}

void coverage() {
    Start start{{},{},8,3,6,3};
    start.dealt.set();
    start.stack.fill(600);
    start.stack[8]=15;
    auto flop=[&] {
        Betting s(start);
        for (auto token:{"c","f","f","f","f","f","c","f","x"})
            s.act(s.actor,hu::parse_action(token));
        return s;
    };
    auto s=flop();
    s.act(1,{hu::Kind::Raise,18});
    Continuation v{};
    v.live=s.live;
    v.actor=2;
    v.street=1;
    for (auto& d:v.draws) {
        d.mass=1./v.trials;
        d.ahead=1u<<8;
    }
    // The last player can add six chips, so they can contest the first
    // 60 committed chips but cannot prevent us winning the side pot of 24.
    auto q=continuation_quote(s,v,main_first);
    near(q.available,84);
    near(q.share*q.available,24);
    near(q.fair*q.available,32);
    // Same count of two contenders but a different seat stayed in.
    start.stack[8]=600;
    v.actor=1;
    v.street=2;
    for (bool strong:{false,true}) {
        auto branch=flop();
        branch.act(1,{hu::Kind::Raise,6});
        branch.act(2,{strong ? hu::Kind::Fold : hu::Kind::Call});
        branch.act(8,{strong ? hu::Kind::Call : hu::Kind::Fold});
        const auto result=continuation_quote(branch,v,main_first);
        near(result.available,60);
        near(result.share,strong ? 0. : 1.);
    }
}

void conditioned() {
    const hu::Hand own{hu::card("Qc"),hu::card("Qd")};
    const auto board=hu::parse_cards("2s4c7d9hJs");
    const Seats live(7u);
    hu::Rng rng(23);
    auto hand=[](const char* a,const char* b) {
        hu::Hand h{hu::card(a),hu::card(b)};
        std::sort(h.begin(),h.end());
        return h;
    };
    const auto a=hand("Ac","Ad"), b=hand("Tc","5c"), c=hand("Ac","Ah"), d=hand("3c","8c");
    // Seat zero has A/B equally often. Seat one has C/D in a 5:1 ratio,
    // but A and C share Ac. The compatible joint law is AD:BC:BD = 1:5:1.
    int trial=-1;
    auto exact=[&](int seat,std::uint64_t blocked,hu::Rng&) {
        if (seat==0) {
            check(std::popcount(blocked)==7,"incorrect board mask");
            return std::pair{++trial<6?a:b,1.};
        }
        check(seat==1 && std::popcount(blocked)==9,"missing opponent blockers");
        if (blocked&(1ULL<<hu::card("Ac"))) return std::pair{d,1./6};
        return std::pair{trial<11?c:d,1.};
    };
    const auto v=continuation_view(own,board,2,live,rng,exact);
    std::array<double,4> p{};
    for (const auto& row:v.draws) p.at(row.ahead)+=row.mass;
    near(p[0],1./7); near(p[1],1./7); near(p[2],5./7); near(p[3],0.);
    near(v.ess,49./(6+1./6));
    check(!v.tempered && !v.fallback,"overcorrected proposal");
    invalid([&]{continuation_view(own,board,2,live,rng,
        [&](int,std::uint64_t,hu::Rng&){return std::pair{a,1.};});});
    invalid([&]{continuation_view(own,board,2,live,rng,
        [&](int,std::uint64_t,hu::Rng&){return std::pair{a,0.};});});
    auto any=[](int,std::uint64_t mask,hu::Rng&) {
        check(std::popcount(mask)==7 || std::popcount(mask)==9,"future board not excluded");
        const int x=std::countr_one(mask),y=std::countr_one(mask|(1ULL<<x));
        return std::pair{hu::Hand{x,y},1.};
    };
    near(continuation_view(own,hu::parse_cards("2s4c7d"),2,live,rng,any).ess,12.);
}

void pressure_features() {
    using continuation_detail::BoardFeatures;
    const auto hand=[](const char* x,const char* y){return hu::Hand{hu::card(x),hu::card(y)};};
    const BoardFeatures wheel(hu::parse_cards("As3d4c"));
    check(wheel.connected(hand("2h","Ts")),"wheel draw");
    const BoardFeatures high(hu::parse_cards("JsKdAc"));
    check(high.connected(hand("Qh","Ts")),"made straight");
    check(!high.connected(hand("2c","4s")),"disconnected hand");
    const BoardFeatures flush(hu::parse_cards("Js8s2d"));
    check(flush.connected(hand("As","5s")),"flush draw");
    check(!flush.connected(hand("Ac","5c")),"backdoor only");
}
} // namespace

int main() {
    samples();
    conditioned();
    weighting();
    coverage();
    pressure_features();
    std::cout<<"WPK9 continuation OK — conditional fields, pressure, "
             <<costs()<<" settlement comparisons\n";
}
