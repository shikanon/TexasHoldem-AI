// How often would this action prefix occur conditional on this fixed runout
// under *native* HU100 base self-play? Never expose future cards to inference.
// The answer is not a population frequency or a weight for averaging games.
#include "hu/decision.hpp"
#include "hu/river.hpp"
#include "hu/range.hpp"

#include <algorithm>
#include <fstream>
#include <iostream>
using namespace hu;

namespace {
double joint(const Ranges& reach, const std::vector<int>& ids) {
    double mass=0;
    for(int i:ids) {
        const auto [a,b]=hand_of(i);
        double marginal=0;
        for(int j:ids) {
            const auto [c,d]=hand_of(j);
            if(a!=c && a!=d && b!=c && b!=d) marginal+=reach[1][j];
        }
        mass+=reach[0][i]*marginal;
    }
    if (!(mass>0 && std::isfinite(mass))) throw std::runtime_error("empty or invalid reach");
    return mass;
}
Json estimate(River& net,const Json& fixture) {
    const auto target=decode(fixture);
    auto s=State::start(target.button);
    std::vector<int> ids;
    Ranges reach{};
    for(int i=0;i<1326;++i) if (!blocked(hand_of(i),target.board)) {
        ids.push_back(i);
        reach[0][i]=reach[1][i]=1.;
    }
    const double initial=joint(reach,ids);
    if (initial!=1081.*990.) throw std::runtime_error("bad joint count");
    double mass=initial;
    Json steps=Json::array();
    for(auto e:target.history) {
        if(s.actor!=e.seat || s.street!=e.street) throw std::runtime_error("wrong public prefix");
        auto policy=net.predict_all(s,64);
        for(int i:ids) {
            bool approximate=false;
            reach[s.actor][i]*=likelihood(policy[i],e.action,approximate);
            if(approximate) throw std::runtime_error("off-menu prefix");
        }
        double next=joint(reach,ids);
        if(next>mass*(1.+1e-9)) throw std::runtime_error("invalid conditional probability");
        steps.push_back({{"street",s.street},{"seat",s.actor},{"action",token(e.action)},
                         {"conditional_probability",next/mass}});
        mass=next;
        advance(s,e.action,target.board);
    }
    if(s!=target) throw std::runtime_error("wrong state");
    auto expected=fixture.at("ranges").get<Ranges>();
    double error=0;
    for(int p:{0,1}) {
        normalize(reach[p],s.board);
        for(int i=0;i<1326;++i) error=std::max(error,std::abs(reach[p][i]-expected[p][i]));
    }
    if(error>1e-9) throw std::runtime_error("frozen range mismatch");
    return {{"id",fixture.at("id")},{"board",cards(s.board)},{"steps",steps},
            {"conditional_prefix_probability",mass/initial},{"max_range_error",error}};
}
} // namespace

int main() try {
    constexpr auto model=".local/models/river-compact.onnx";
    River net(model,2);
    std::ifstream f("tests/river_audit_ranges.json");
    Json rows=Json::array();
    for(auto& fixture:Json::parse(f)) rows.push_back(estimate(net,fixture));
    if(rows.size()!=6) throw std::runtime_error("incomplete suite");
    std::cout<<Json{{"cases",rows},
        {"scope","P(exact action prefix | fixed board), base vs base; not full-game occurrence rates"}}
        .dump(2)<<'\n';
} catch(const std::exception& e) {std::cerr<<e.what()<<'\n';return 1;}
