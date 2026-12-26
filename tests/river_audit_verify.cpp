// Independent closed-form attack check on the frozen benchmark.
// clang++ -std=c++20 -O3 -Iinclude -isystem .local/include tests/river_audit_verify.cpp build/{game,river,common}.o -L.local/onnx/lib -lonnxruntime -Wl,-rpath,@executable_path/../.local/onnx/lib -o build/river_audit_verify
// build/river_audit_verify .local/models/river-compact.onnx build/river-audit-test.json
#include "hu/decision.hpp"
#include "hu/river.hpp"
#include <algorithm>
#include <fstream>
#include <iostream>

using namespace hu;
namespace {
void check(bool valid) {
    if (!valid) throw std::runtime_error("river report verification failed");
}
Json read(const char* path) {
    std::ifstream f(path);
    return Json::parse(f);
}
Json attack(const Json& spot,const Json& report,River& net) {
    const auto root=decode(spot);
    check(report.at("id")==spot.at("id") && encode(root)==report.at("public"));
    auto prior=spot.at("ranges").get<Ranges>();
    State faced=root;
    // All hands take the same jam, so no adversary cards inform our action.
    const bool can_jam=root.legal({Kind::Raise,root.max_to()});
    if (can_jam) faced.act({Kind::Raise,root.max_to()});
    check(faced.call()>0 && !faced.legal({Kind::Raise,faced.max_to()}));
    int defender=faced.actor;
    const auto policy=net.predict_all(faced,128);
    const double lost=(faced.initial-faced.stack[defender])/100.;
    std::array<int,1326> ranks{};
    std::vector<int> live;
    for (int i=0;i<1326;++i) {
        auto hand=hand_of(i);
        if (blocked(hand,root.board)) continue;
        ranks[i]=rank7(hand,root.board);
        live.push_back(i);
    }
    double mass=0, fold=0, defender_ev=0, optimum=0;
    for (int i:live) {
        double marginal=0, call_ev=0;
        auto [a,b]=hand_of(i);
        for (int j:live) {
            auto [c,d]=hand_of(j);
            if (a==c || a==d || b==c || b==d) continue;
            double reach=prior[defender][i]*prior[1-defender][j];
            marginal+=reach;
            call_ev+=reach*100*((ranks[i]>ranks[j])-(ranks[i]<ranks[j]));
        }
        const double pf=prob(policy[i],{Kind::Fold});
        const double fold_ev=-lost*marginal;
        mass+=marginal;
        fold+=pf*marginal;
        defender_ev+=pf*fold_ev+(1-pf)*call_ev;
        optimum+=std::max(call_ev,fold_ev);
    }
    check(std::abs(mass-report.at("compatible_mass").get<double>())<1e-8);
    const auto br=report.at("model").at("br_bb").get<std::array<double,2>>();
    const double attacker=-defender_ev/mass;
    if (can_jam) {
        // The maximum over every strategy must dominate this explicit attack.
        check(br[1-defender]+1e-7>=attacker);
        return {{"id",spot.at("id")},{"attacker",1-defender},{"defender_fold_pct",100*fold/mass},
                {"always_jam_ev_bb",attacker},{"optimal_attack_ev_bb",br[1-defender]}};
    }
    // Once facing a jam the only strategic choice is call/fold. Both BR
    // values must agree with this direct calculation to floating precision.
    check(std::abs(br[defender]-optimum/mass)<1e-7);
    check(std::abs(br[1-defender]-attacker)<1e-7);
    return {{"id",spot.at("id")},{"call_fold_checked",true},{"loss_bb",(optimum-defender_ev)/mass}};
}
}
int main(int argc,char** argv) try {
    if (argc!=3) throw std::runtime_error("usage: river_audit_verify MODEL RIVER_REPORT");
    auto report=read(argv[2]);
    auto suite=read("tests/river_audit_ranges.json");
    check(report.at("suite")=="hu100-river-6-v1" && suite.size()==6 && report.at("cases").size()==6);
    River net(argv[1]);
    Json attacks=Json::array();
    for (size_t i=0;i<suite.size();++i) attacks.push_back(attack(suite[i],report.at("cases")[i],net));
    std::cout << Json{{"verified",true},{"cases",attacks}}.dump(2) << '\n';
} catch (const std::exception& e) {
    std::cerr << e.what() << '\n';
    return 1;
}
