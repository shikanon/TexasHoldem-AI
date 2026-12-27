// Offline only. One masked action per public history. The attacker's own
// range changes, so their counterfactual BR values can be reweighted exactly.
#define HU_PLAN_AUDIT
#include "mix_audit.cpp"
#include "../src/arena.cpp"

namespace {
struct Spot {
    int deal, index, p, lo, x, hi;
    double linear, harmonic;
    State root;
};

std::optional<Spot> select_spot(River& net,int deal,const State& root,bool script) {
    State s;
    std::optional<Spot> spot;
    int missing=0;
    for (auto e:root.history) {
        if (e.action.kind==Kind::Raise) {
            int j=0;
            while (blocked(hand_of(j),s.board)) ++j;
            const auto d=net.predict(s,hand_of(j));
            int l=0,h=s.max_to(),x=e.action.to;
            bool present=false;
            for (auto [a,w]:d) if (a.kind==Kind::Raise) {
                if (a.to<x) l=std::max(l,a.to);
                if (a.to>x) h=std::min(h,a.to);
                present|=a.to==x;
            }
            if (!present) {
                require(script && s.actor==0,"unexpected off-menu action");
                ++missing;
            }
            if (!spot && l && h<s.max_to() && present!=script) {
                // Sizes are increments beyond calling, in units of the pot after calling.
                double t=double(h-x)/(h-l), offset=s.pot()+s.call()-s.bet[1-s.actor];
                spot=Spot{deal,int(s.history.size()),s.actor,l,x,h,t,t*(offset+l)/(offset+x),root};
            }
        }
        advance(s,e.action,root.board);
    }
    require(s==root,"bad history");
    return missing==int(script) ? spot : std::nullopt;
}

std::vector<Spot> select_panel(River& net,const char* log,bool script) {
    std::ifstream f(log);
    Json head; f>>head;
    const auto seed=std::stoull(head.at("seed").get<std::string>());
    require(head.at("deals")==1024 && head.at("offset")==0 && head.at("mode")=="base" &&
            head.at("opponent")== (script?"maniac":"river") && head.at("threads")==2 &&
            head.at("rules")=="HU100-50-100-0-0-v1","invalid arena cohort");
    std::vector<Spot> panel;
    for (int i=0;i<1024;++i) {
        Json row; f>>row;
        const auto& hand=row.at("new").at(int(script));
        require(row.at("index")==i && hand.at("seat")==int(script),"wrong order");
        State s;
        auto board=Deal::from_seed(derive(derive(seed,i),0)).board;
        for (const auto& t:hand.at("actions")) {
            if (s.terminal || s.street==3) break;
            advance(s,parse_action(t.get<std::string>()),board);
        }
        if (s.terminal || s.street!=3 || !s.stack[0] || !s.stack[1]) continue;
        if (auto q=select_spot(net,i,s,script)) panel.push_back(*q);
    }
    Json end; f>>end;
    require(end.at("new_stats").at("emergencies")==0,"emergency");
    require(panel.size()>=32,"not enough roots");
    return panel;
}

// All four reaches below are unnormalized. No per-hand renormalization of
// the remaining menu after masking. Later observations keep the exact state.
struct Inputs {Range defender,low,high,truth;};
Inputs replay(const PublicTables& tables,const Spot& q,bool script) {
    Inputs z;
    for (auto r:{&z.defender,&z.low,&z.high,&z.truth}) r->fill(1);
    State s;
    for (auto e:q.root.history) {
        const auto& tab=tables.get(s);
        for (int i=0;i<1326;++i) {
            Hand h=hand_of(i);
            if (blocked(h,q.root.board)) continue;
            const auto& d=tab[i];
            if (s.actor!=q.p) {
                z.defender[i]*=prob(d,e.action);
                continue;
            }
            z.truth[i]*=script?prob(scripted("maniac",s,h),e.action):prob(d,e.action);
            if (int(s.history.size())==q.index) {
                z.low[i]*=prob(d,{Kind::Raise,q.lo});
                z.high[i]*=prob(d,{Kind::Raise,q.hi});
            } else {
                z.low[i]*=prob(d,e.action);
                z.high[i]*=prob(d,e.action);
            }
        }
        advance(s,e.action,q.root.board);
    }
    for (auto r:{&z.defender,&z.low,&z.high,&z.truth})
        for (int i=0;i<1326;++i) if (blocked(hand_of(i),s.board)) (*r)[i]=0;
    normalize(z.defender,s.board);
    return z;
}

double dot(const Range& a,const Range& b) {
    return std::inner_product(a.begin(),a.end(),b.begin(),0.);
}
Range compatible(const Range& d) {
    std::array<double,52> cards{};
    const double total=std::accumulate(d.begin(),d.end(),0.);
    for (int i=0;i<1326;++i) for (auto c:hand_of(i)) cards[c]+=d[i];
    Range m;
    for (int i=0;i<1326;++i) {
        auto [a,b]=hand_of(i);
        m[i]=std::max(0.,total-cards[a]-cards[b]+d[i]);
    }
    return m;
}
Range joint(Range r,const Range& m) {
    double z=dot(r,m);
    require(z>0 && std::isfinite(z),"zero compatible mass");
    for (auto& x:r) x/=z;
    return r;
}
Range blend(const Range& a,const Range& b,double t) {
    require(t>=0 && t<=1,"bad interpolation");
    Range r;
    for (int i=0;i<1326;++i) r[i]=std::lerp(b[i],a[i],t);
    return r;
}
double tv(const Range& a,const Range& b,const Range& m) {
    double diff=0;
    for (int i=0;i<1326;++i) diff+=m[i]*std::abs(a[i]-b[i]);
    return diff/2;
}

// Input is the attacker's reach divided by the compatible joint mass.
// DCFR takes separately normalized priors, so normalize a private copy.
RiverPlan plan(const Spot& q,const Range& d,const Range& a) {
    Ranges r;
    r[q.p]=a;
    normalize(r[q.p],q.root.board);
    r[1-q.p]=d;
    auto x=solve_river_plan(q.root,r,30000,3200,.10,true);
    require(x.root.status=="ok" && x.root.error_pct<=.10,"uncertified offline solve");
    near(dot(a,x.root.br_cfv[q.p]),x.root.br_ev[q.p]);
    return x;
}

struct Candidate {
    std::string name;
    Range a;
    RiverPlan strategy;
    Pair bounds;
    double worst() const {return std::max(bounds[0],bounds[1]);}
};
std::vector<Candidate> candidates(const Spot& q,const Range& d,const Range& low,const Range& high) {
    const auto m=compatible(d),l=joint(low,m),h=joint(high,m);
    auto left=plan(q,d,l), right=plan(q,d,h);
    std::vector<Candidate> choices;
    auto add_choice=[&](std::string name,const Range& a,RiverPlan strategy) {
        const auto& cf=strategy.root.br_cfv[q.p];
        // The attacker's true game value is at least minus the other
        // player's BR against the endpoint solution. Use the same endpoint
        // lower bound across candidates. Truth is never supplied here.
        Pair bounds{dot(l,cf)+left.root.br_ev[1-q.p],dot(h,cf)+right.root.br_ev[1-q.p]};
        require(std::min(bounds[0],bounds[1])>=-eps,"negative security bound");
        choices.push_back({name,a,std::move(strategy),bounds});
    };
    auto linear=joint(blend(low,high,q.linear),m);
    auto post=blend(l,h,q.linear), harmonic=blend(l,h,q.harmonic);
    add_choice("linear",linear,plan(q,d,linear));
    add_choice("nearest",q.linear>=.5?l:h,q.linear>=.5?left:right);
    add_choice("posterior",post,plan(q,d,post));
    add_choice("harmonic",harmonic,plan(q,d,harmonic));
    return choices;
}

// Reconstruct the entire policy using public paths for an independent
// hand-pair enumeration. No projection is allowed for the solver's own tree.
void export_plan(const RiverPlan& solved,const State& s,int left,std::vector<int>& path,
                 std::map<std::string,PolicyTable>& out) {
    if (s.terminal) return;
    out.emplace(encode(s).dump(),solved.tables.at(path));
    for (auto a:menu(s,left,true)) {
        auto child=s;
        child.act(a);
        path.push_back(a.to);
        export_plan(solved,child,left-(a.kind==Kind::Raise),path,out);
        path.pop_back();
    }
}

Json public_row(const Spot& q) {
    const auto& e=q.root.history.at(q.index);
    auto out=encode(q.root);
    out.update(Json{{"deal",q.deal},{"pot_bb",q.root.pot()/100.},{"actor",q.p},{"index",q.index},
                    {"street",e.street},{"amounts",{q.lo,q.x,q.hi}},
                    {"linear_weight",q.linear},{"harmonic_weight",q.harmonic}});
    return out;
}

Json evaluate_spot(PublicTables& tables,const Spot& q,bool script) {
    tables.prepare(q.root,2,true);
    auto z=replay(tables,q,script);
    auto choices=candidates(q,z.defender,z.low,z.high);
    auto pick=std::min_element(choices.begin(),choices.end(),
        [](const Candidate& a,const Candidate& b){return a.worst()<b.worst();});
    const auto m=compatible(z.defender),truth=joint(z.truth,m);
    Ranges r;
    r[q.p]=z.truth;
    normalize(r[q.p],q.root.board);
    r[1-q.p]=z.defender;
    Audit audit(q.root,r);
    near(dot(m,r[q.p]),audit.mass);
    const auto ref=plan(q,z.defender,truth);
    std::map<std::string,PolicyTable> deployed;
    std::vector<int> path;
    export_plan(pick->strategy,q.root,2,path,deployed);
    require(deployed.size()==pick->strategy.tables.size(),"missing paths");
    auto tree=audit.build(q.root,2,nullptr,&deployed,true);
    require(audit.mapped==0,"deployed action projected");
    double direct=audit.score(tree,Policy::Model).br[q.p];
    near(direct,dot(truth,pick->strategy.root.br_cfv[q.p]));
    auto fallback=audit.build(q.root,2,nullptr,&tables.tables,true);
    double base=audit.score(fallback,Policy::Model).br[q.p];
    double factor=100./q.root.pot();
    Json stats;
    for (const auto& c:choices) {
        double br=dot(truth,c.strategy.root.br_cfv[q.p]);
        require(br+ref.root.br_ev[1-q.p]>=-eps,"invalid reference");
        stats[c.name]={{"tv",tv(truth,c.a,m)},{"br_bb",br/100},{"gap_pct",c.strategy.root.error_pct},
                       {"low_bound_pct",c.bounds[0]*factor},{"high_bound_pct",c.bounds[1]*factor}};
    }
    auto out=public_row(q);
    out.update(Json{{"choice",pick->name},
                    {"reference_value_bb",{-ref.root.br_ev[1-q.p]/100,ref.root.br_ev[q.p]/100}},
                    {"direct_br_bb",direct/100},{"projected_br_bb",base/100},{"methods",stats}});
    return out;
}

void unit() {
    self_test(); // The independent tree scorer must also pass its analytic game.
    // Audit summaries use BB. The counterfactual values above use chips.
    auto fixture=restricted(Outcome{{150.,-100.},{125.,-125.}},1000);
    near(fixture.at("br_bb").at(0).get<double>(),1.5);
    near(fixture.at("exploitability_pct").get<double>(),2.5);
    Range d{},l{},h{};
    d[combo(0,1)]=.4; d[combo(2,3)]=.6;
    l[combo(0,2)]=1; l[combo(0,4)]=.8;
    h[combo(4,5)]=.1;
    auto m=compatible(d);
    near(m[combo(0,2)],0); near(m[combo(0,1)],.6);
    near(m[combo(0,4)],.6); near(m[combo(4,5)],1);
    auto a=joint(l,m),b=joint(h,m);
    near(tv(a,b,m),1);
    near(tv(blend(a,b,.5),b,m),.5);
    near(tv(joint(blend(l,h,.5),m),b,m),.48/.58);
    for (double t:{0.,.2,.5,1.}) {
        auto z=blend(a,b,t);
        near(dot(z,m),1.);
        near(tv(z,a,m),1-t);
    }
    std::cout<<"Range joint mass, card removal, mixture and TV checks passed\n";
}
}

int main(int argc,char** argv) try {
    if (argc==2 && std::string_view(argv[1])=="--self-test") {unit(); return 0;}
    const bool selection=argc==5 && std::string_view(argv[4])=="--selection";
    require(argc==4 || selection,"expected MODEL LOG river|maniac [--selection]");
    bool script=std::string_view(argv[3])=="maniac";
    require(script || std::string_view(argv[3])=="river","unknown panel");
    PublicTables tables(argv[1]);
    auto panel=select_panel(tables.net,argv[2],script);
    std::cout<<Json{{"panel",argv[3]},{"eligible",panel.size()},{"count",32}}.dump()<<std::endl;
    for (int i=0;i<32;++i)
        std::cout<<(selection?public_row(panel[i]):evaluate_spot(tables,panel[i],script)).dump()<<std::endl;
} catch (const std::exception& e) {
    std::cerr<<e.what()<<'\n';
    return 1;
}
