#include "hu/decision.hpp"
#include "hu/lbr.hpp"
#include "hu/cfr.hpp"

#include <algorithm>
#include <fstream>
#include <iostream>
#include <numeric>
#include <optional>
#include <set>

namespace hu {
namespace {
// Scripts have no access to the dealer: only public history and own cards.
// The proxy for hand strength is intentionally simple and interpretable.
double strength(const State& s,Hand h) {
    int a=h[0]%13,b=h[1]%13;
    if (a<b) std::swap(a,b);
    if (!s.street) {
        if (a==b) return .61+.032*a;
        return .045*a+.023*b+(h[0]/13==h[1]/13?.10:0)+(a-b==1?.06:0);
    }
    std::array<int,13> counts{};
    std::array<int,4> suit{};
    int top=0;
    for (auto c:s.board) { ++counts[c%13]; ++suit[c/13]; top=std::max(top,c%13); }
    int matches=counts[a]+(a!=b?counts[b]:1);
    ++suit[h[0]/13]; ++suit[h[1]/13];
    int n=*std::max_element(suit.begin(),suit.end());
    if (s.street==3) {
        const int category=rank7(h,s.board)>>20;
        if (category>=2) return std::min(1.,.67+.065*category);
    }
    if (n>=5 || matches>=2) return .92;
    if (matches) return a>=top?.76:.59;
    if (s.street<3 && n==4) return .53;
    return .10+.018*a;
}
const std::set<std::string> opponents={
    "cfr","cfr-menu","cfr-fixture","river","lbr","lbr-wide","tag","lag","nit","station","maniac","delay",
    "min","overbet","nearjam","odd","limpraise","long","fold","call","random"
};
Dist scripted(const std::string& name,const State& s,Hand h) {
    Action passive={s.call()?Kind::Call:Kind::Check};
    Action abandon={s.call()?Kind::Fold:Kind::Check};
    bool can_raise=s.legal({Kind::Raise,s.max_to()});
    auto bet=[&](double pct) {
        if (!can_raise) return passive;
        int amt=s.bet[1-s.actor]+int(std::round(pct*(s.pot()+s.call())));
        return Action{Kind::Raise,std::clamp(amt,s.min_to(),s.max_to())};
    };
    if (name=="fold") return {{abandon,1}};
    if (name=="call") return {{passive,1}};
    if (name=="random") {
        Dist out;
        for (auto a:{abandon,passive,bet(.33),bet(1),bet(100)}) add(out,a,.2);
        return out;
    }
    if (name=="long") return {{can_raise?bet(0):passive,1}};
    auto raise=bet(.75);
    double power=strength(s,h),price=double(s.call())/(s.pot()+s.call());
    double floor=.37, aggression=.6, bluff=.08;
    if (name=="nit") { floor=.65; aggression=.45; bluff=.01; }
    else if (name=="lag") { floor=.20; aggression=.80; bluff=.29; }
    else if (name=="station") { floor=-.35; aggression=.14; bluff=.01; }
    else if (name=="maniac") { floor=.05; aggression=.97; bluff=.62; raise=bet(1.5); }
    else if (name=="delay") {
        if (s.street<=1) return {{passive,1}};
        aggression=.87; bluff=.36;
    }
    if (name=="min" || name=="overbet" || name=="nearjam" || name=="odd" || name=="limpraise") {
        if (name=="limpraise" && s.history.empty()) return {{passive,1}};
        if (name=="min") raise=bet(0);
        if (name=="overbet") raise=bet(1.75);
        if (name=="nearjam" && can_raise) raise={Kind::Raise,std::max(s.min_to(),s.max_to()-1)};
        if (name=="odd") raise=bet(std::array<double,4>{.83,.37,1.37,.83}[s.street]);
        aggression=.88; bluff=.39; floor=.23;
    }
    double r=can_raise?(power>.6?aggression:bluff):0;
    if (s.call()>s.pot()/3 && power<.7) r*=.3;
    double f=s.call()?(power<floor+.6*price?.90:.04):0;
    Dist out;
    add(out,abandon,(1-r)*f);
    add(out,passive,(1-r)*(1-f));
    if (r) add(out,raise,r);
    return out;
}

struct Opponent {
    std::string id;
    std::unique_ptr<River> net;
    std::unique_ptr<Lbr> lbr;
    std::unique_ptr<CfrBridge> cfr;
    Opponent(std::string name,const Config& c,const Json& q):id(std::move(name)) {
        if (!opponents.contains(id)) throw std::invalid_argument("unknown opponent "+id);
        if (id=="cfr" || id=="cfr-menu" || id=="cfr-fixture") {
            cfr=std::make_unique<CfrBridge>(c,q.value("cfr-python","python3"),id=="cfr-fixture");
            cfr->warmup();
        }
        if (id=="river" || id.starts_with("lbr")) {
            net=std::make_unique<River>(c.opponent_model,c.threads);
            if (id!="river") lbr=std::make_unique<Lbr>(*net);
        }
    }
    Dist act(const State& s,Hand h) {
        Dist result;
        if (cfr) result=cfr->query(s,h);
        else if (lbr && s.street==3) result=lbr->respond(s,h,id=="lbr-wide");
        else if (net) result=net->predict(s,h);
        else result=scripted(id,s,h);
        check_policy(s,result);
        if (id=="cfr-menu") {
            // The release returns its entire native menu including zeroes.
            const auto expected=cfr_menu(s);
            if (expected.size()!=result.size() ||
                !std::equal(expected.begin(),expected.end(),result.begin(),
                            [](Action a,const Choice& x){ return a==x.action; }))
                throw std::logic_error("CFR native menu disagrees with projection menu");
        }
        return result;
    }
};
struct Counters {
    int count=0, scheduled=0, passed=0, adopted=0, emergencies=0, late=0,over10=0;
    double peak_ms=0;
    long peak_mb=0;
    Json reasons=Json::object();
    void record(const Json& j,double elapsed) {
        ++count;
        if (j.at("scheduled")==true) {
            ++scheduled;
            std::string status=j.at("status");
            reasons[status]=reasons.value(status,0)+1;
            if (elapsed<3000 && status=="ok" && j.contains("candidate") && !j.value("approximate",true)) ++passed;
        }
        adopted+=j.at("source")=="experimental_dcfr";
        emergencies+=j.at("source")=="emergency";
        peak_ms=std::max(peak_ms,elapsed);
        late+=elapsed>=3000;
        over10+=elapsed>10000;
        peak_mb=std::max(peak_mb,j.at("footprint_mib").get<long>());
    }
    Json json() const {
        return {{"decisions",count},{"scheduled",scheduled},{"certified_local",passed},{"adopted",adopted},
            {"max_ms",peak_ms},{"emergencies",emergencies},{"ge_3s",late},{"gt_10s",over10},
            {"sampled_peak_mib",peak_mb},{"statuses",reasons}};
    }
};
struct Version {
    Controller controller;
    Counters metrics;
    double chips=0;
    explicit Version(Config c):controller(c) { controller.warmup(); }
    Json run(const Deal& d,Opponent& other,int hero,uint64_t stream) {
        controller.new_hand();
        State s;
        Rng our_rng(derive(stream,0)),their_rng(derive(stream,1));
        Json trace=Json::array();
        Json external=Json::array();
        Json projections;
        const bool restrict_menu=other.id=="cfr-menu";
        if (restrict_menu) projections=Json::array();
        int fallbacks=0;
        int approx=0;
        while (!s.terminal) {
            auto h=d.hands[s.actor];
            Action a;
            if (s.actor==hero) {
                auto start=now_ms();
                // Replay the same uniform against the projected CDF. The live
                // stream advances just once, as in the unrestricted match.
                std::optional<Rng> replay;
                if (restrict_menu) replay.emplace(our_rng);
                auto r=controller.choose(s,h,our_rng);
                if (restrict_menu) {
                    auto p=project_cfr_menu(s,r.policy);
                    auto selected=sample(p.policy,*replay);
                    // Base inference uses the actual public history, and no
                    // saved ranges. Drop a superseded action commitment.
                    if (selected!=r.action) controller.new_hand();
                    r.action=selected;
                    r.policy=std::move(p.policy);
                    projections.push_back({s.history.size(),p.moved,p.clipped});
                }
                auto elapsed=now_ms()-start;
                a=r.action;
                metrics.record(r.stats,elapsed);
                trace.push_back({s.history.size(),r.stats["source"],r.stats["status"],elapsed,prob(r.policy,a)});
            } else {
                auto dist=other.act(s,h);
                if (other.cfr) {
                    external.push_back(other.cfr->last);
                    const auto& mode=other.cfr->last.at("mode");
                    fallbacks+=mode=="uniform" || mode=="synthetic_menu";
                }
                if (other.lbr && s.street==3 && other.lbr->approximate()) ++approx;
                a=sample(dist,their_rng);
            }
            advance(s,a,d.board);
        }
        int net=s.payoff(hero,d.hands);
        if (s.payoff(1-hero,d.hands)!=-net) throw std::logic_error("non-zero-sum game");
        chips+=net;
        Json hand={{"seat",hero},{"net",net},{"actions",encode(s)["actions"]},{"decisions",trace},
                   {"lbr_interpolations",approx}};
        if (other.cfr) {
            hand["cfr_trace"]=std::move(external);
            hand["cfr_fallbacks"]=fallbacks;
        }
        if (restrict_menu) hand["menu_trace"]=std::move(projections);
        return hand;
    }
};
}
int arena(const Config& c,const Json& q) {
    const int n=q.value("deals",100);
    const int offset=q.value("offset",0);
    if (n<1 || n>100000000 || offset<0 || offset>2000000000) throw std::invalid_argument("bad sample size");
    auto seed=q.value("seed",uint64_t(20261226));
    auto name=q.value("opponent","tag");
    if (name=="list") { std::cout<<Json(opponents).dump()<<"\n"; return 0; }
    if (name=="cfr-menu" && (c.mode!="base" || q.value("old","base")!="base"))
        throw std::invalid_argument("cfr-menu requires base mode for both versions");
    Opponent other(name,c,q);
    Version candidate(c);
    std::unique_ptr<Version> old;
    if (q.contains("old")) {
        auto prior=c;
        prior.mode=q.at("old");
        prior.wide=false;
        prior.model=q.value("old-model",c.model);
        old=std::make_unique<Version>(prior);
    }
    std::ofstream log;
    if (q.contains("output")) {
        auto path=q.at("output").get<std::string>();
        if (std::ifstream(path).good()) throw std::invalid_argument("refusing to overwrite arena log");
        log.exceptions(std::ios::failbit|std::ios::badbit);
        log.open(path);
    }
    Json summary={{"mode",c.mode},{"old",q.value("old","")},{"wide",c.wide},{"limit_ms",c.limit_ms},
        {"threads",c.threads},{"model",c.model.substr(c.model.find_last_of("/")+1)},
        {"old_model",q.value("old-model","same")},{"seed",std::to_string(seed)},{"deals",n},{"offset",offset},{"opponent",name},
        {"rules","HU100-50-100-0-0-v1"}};
    const auto digest=file_hash(c.model);
    if (!digest.empty()) {
        summary["model_sha256"]=digest;
        if (other.net) summary["opponent_sha256"]=file_hash(c.opponent_model);
        if (old) summary["old_sha256"]=file_hash(q.value("old-model",c.model));
    }
    if (other.cfr) {
        summary["opponent_release"]=other.cfr->identity.at("release");
        summary["opponent_sha256"]=other.cfr->identity.at("weights_sha256");
    }
    if (name=="cfr-menu") summary["menu_projection"]="cfr-v2-linear-v1";
    if (log.is_open()) log<<summary.dump()<<std::endl;
    const double start=now_ms();
    for (int i=offset;i<offset+n;++i) {
        auto block=derive(seed,i);
        auto deal=Deal::from_seed(derive(block,0));
        Json row={{"index",i}};
        auto play=[&](Version& v,const char* key) {
            row[key]=Json::array();
            for (int p:{0,1}) row[key].push_back(v.run(deal,other,p,derive(block,p+1)));
        };
        // Alternate order to distribute systematic changes in machine load.
        if (old && (i&1)) play(*old,"old");
        play(candidate,"new");
        if (old && !(i&1)) play(*old,"old");
        if (log.is_open()) log<<row.dump()<<'\n';
    }
    if (other.cfr) summary["external_actions"]=other.cfr->counts;
    summary["elapsed_s"]=(now_ms()-start)/1000;
    summary["bb100"]=candidate.chips/(2*n);
    summary["new_stats"]=candidate.metrics.json();
    if (old) {
        summary["old_bb100"]=old->chips/(2*n);
        summary["old_stats"]=old->metrics.json();
        summary["delta_bb100"]=(candidate.chips-old->chips)/(2*n);
    }
    if (log.is_open()) { log<<summary.dump()<<std::endl; log.close(); }
    std::cout<<summary.dump(2)<<"\n";
    return 0;
}
}
