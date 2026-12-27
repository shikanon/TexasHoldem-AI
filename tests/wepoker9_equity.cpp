#include "multi/equity.hpp"
#include "multi/preflop_prior.hpp"

#include <cmath>
#include <iostream>

namespace {
void near(double a, double b) {
    if (std::abs(a-b)>1e-10 || !std::isfinite(a)) throw std::runtime_error("unexpected field share");
}
}

int main() {
    using namespace multi;
    hu::Rng rng(29);
    const auto tie=field_shares({0,1},hu::parse_cards("TsJsQsKsAs"),8,rng);
    const auto nuts=field_shares({hu::card("Ts"),hu::card("Js")},hu::parse_cards("QsKsAs"),8,rng);
    for (int i=0;i<=8;++i) {
        near(tie[i],1./(i+1));
        near(nuts[i],1.);
    }
    const auto sample=field_shares({10,9},hu::parse_cards("5d6hQh"),8,rng);
    for (int j=1;j<=8;++j) if (sample[j]>sample[j-1]) throw std::runtime_error("non-nested equity");
    for (const auto& row:equity_ppm) {
        int prev=1000000;
        for (auto v:row) {
            if (v<=0 || v>prev) throw std::runtime_error("invalid prior");
            prev=v;
        }
    }
    if (equity_ppm[168][0]<820000 || equity_ppm[168][7]<300000)
        throw std::runtime_error("unexpected AA prior");
    Start start{{10,10,10,600,600,600,600,600,600},{},8,3,6,3};
    start.dealt.set();
    Betting table(start);
    for (auto token:{"c","c","c","f","f","f","f","c","x","r1","c","c","r18","c","r18"})
        table.act(table.actor,hu::parse_action(token));
    // Three all-ins. Main pool 62, heads-up side pool 70 after a call.
    if (table.actor!=4 || table.street!=2 || table.call()!=18) throw std::runtime_error("bad fixture");
    Shares shares{};
    shares[1]=.80;
    shares[4]=.10;
    const Fees main{FeeMode::Fixed100,Rounding::Floor,Allocation::MainFirst};
    const auto q=quote_call(table,shares,main);
    near(q.available,32);
    near(q.share,.80);
    near(q.fair,.50);
    near(q.price,18./32);
    auto prop=main;
    prop.allocation=Allocation::Proportional;
    auto a=quote_call(table,shares,prop);
    near(a.available,32);
    if (a.share>=q.share || a.share<=.10) throw std::runtime_error("ignored main pot");
    std::cout<<"WPK9 field equity, ties, side pots and prior passed\n";
}
