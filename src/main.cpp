#include "hu/decision.hpp"
#include "hu/solver.hpp"

#include <algorithm>
#include <array>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <set>
#include <sstream>
#ifdef __APPLE__
#include <mach-o/dyld.h>
#include <CommonCrypto/CommonDigest.h>
#endif

namespace hu {
std::string file_hash(const std::string& path) {
#ifdef __APPLE__
    std::ifstream in(path,std::ios::binary|std::ios::ate);
    if (!in || in.tellg()<=0 || in.tellg()>50*1024*1024) return {};
    // Verify weights using a bounded buffer, including before engine startup.
    auto remaining=static_cast<std::streamsize>(in.tellg());
    std::array<char,64*1024> bytes;
    CC_SHA256_CTX ctx;
    if (!CC_SHA256_Init(&ctx)) return {};
    in.seekg(0);
    while (remaining>0) {
        const auto count=std::min(remaining,std::streamsize(bytes.size()));
        if (!in.read(bytes.data(),count) || !CC_SHA256_Update(&ctx,bytes.data(),CC_LONG(count))) return {};
        remaining-=count;
    }
    if (in.peek()!=std::char_traits<char>::eof() || in.bad()) return {};
    unsigned char digest[CC_SHA256_DIGEST_LENGTH];
    if (!CC_SHA256_Final(digest,&ctx)) return {};
    std::string out;
    for (auto c:digest) { out+="0123456789abcdef"[c>>4]; out+="0123456789abcdef"[c&15]; }
    return out;
#else
    (void)path;
    return {};
#endif
}
namespace {
std::string executable() {
#ifdef __APPLE__
    char path[4096];
    uint32_t size=sizeof(path);
    if (_NSGetExecutablePath(path,&size)) throw std::runtime_error("executable path too long");
    return std::filesystem::canonical(path);
#else
    return std::filesystem::canonical("/proc/self/exe");
#endif
}
// Use the optimized graph automatically only when its bytes match the
// independently checked artifact. A locally rebuilt graph can be selected
// explicitly after running tests/verify_onnx.py.
std::string pinned_model(const std::filesystem::path& dir) {
#ifdef __APPLE__
    auto matches=[](const std::filesystem::path& path,std::string_view hash) {
        return file_hash(path)==hash;
    };
    if (matches(dir/"river-compact.onnx","a6237917115b194655b1ea31ed61ed0c05b3c62169fb44fdedec770d793a32cf"))
        return dir/"river-compact.onnx";
    if (!matches(dir/"river.onnx","6477e8e723ae38543c3f6135b77e55a8742da15f7e855ba187c792bb7ca98ad5"))
        throw std::runtime_error("missing or unverified base model, run make setup");
#endif
    return dir/"river.onnx";
}
uint64_t entropy() {
    std::random_device rd;
    return uint64_t(rd())<<32 | rd();
}
Json legal_actions(const State& s) {
    auto a=Json::array();
    for (auto k:{Kind::Fold,Kind::Check,Kind::Call}) if (s.legal({k})) a.push_back(token({k}));
    if (s.legal({Kind::Raise,s.max_to()})) a.push_back("r");
    return a;
}
Json visible(const State& s) {
    auto j=encode(s);
    auto history=Json::array();
    for (auto e:s.history) history.push_back({{"seat",e.seat},{"street",e.street},{"action",token(e.action)}});
    j.update({{"history",history},{"event",s.history.size()},{"stack",s.stack},{"bet",s.bet},
        {"pot",s.pot()},{"actor",s.actor},{"street",s.street},{"legal",legal_actions(s)},
        {"min_to",s.min_to()},{"max_to",s.max_to()},{"call",s.terminal?0:s.call()},
        {"terminal",s.terminal},{"folded",s.folded}});
    return j;
}
Hand read_hand(const State& s,const Json& j) {
    auto a=parse_cards(j.at("hand").get<std::string>());
    if (a.size()!=2 || a[0]==a[1] || blocked({a[0],a[1]},s.board))
        throw std::invalid_argument("two distinct live hole cards required");
    return {a[0],a[1]};
}

class Table {
    TablePlayer controller;
    std::string mode;
    Rng dealer,random;
    State s;
    Deal deal;
    int id=0;
    int64_t score=0;
    Json review=Json::array();
    Json ai=nullptr;
    void step() {
        while (!s.terminal && s.actor==1) {
            auto d=controller.choose(s,deal.hands[1],random);
            ai={{"ms",d.stats.at("ms")},{"status",d.stats.at("status")},{"source",d.stats.at("source")}};
            if (d.stats.value("approximate",false)) ai["approximate"]=true;
            if (d.stats.contains("gap_pct") && d.stats.at("gap_pct")>=0) ai["gap_pct"]=d.stats.at("gap_pct");
            if (d.stats.contains("gap_scope")) ai["gap_scope"]=d.stats.at("gap_scope");
            auto row=ai;
            row.update({{"event",s.history.size()},{"street",s.street},{"action",token(d.action)},
                        {"policy",encode(d.policy)}});
            review.push_back(std::move(row));
            advance(s,d.action,deal.board);
        }
        if (s.terminal) score+=s.payoff(0,deal.hands);
    }
public:
    Table(const Config& c,uint64_t seed):controller(c),mode(c.mode),dealer(derive(seed,0)),random(derive(seed,1)) {

    }
    Json request(const Json& q) {
        auto op=q.at("op").get<std::string>();
        if (op=="new" || (op=="state" && !id)) {
            if (id && !s.terminal) throw std::invalid_argument("hand in progress");
            if (q.contains("id") && q.at("id")!=id) throw std::invalid_argument("stale hand");
            auto chosen=q.value("mode",mode);
            controller.new_hand(chosen);
            mode=chosen;
            deal=Deal::from_seed(dealer());
            s=State::start(id%2);
            ++id;
            ai=nullptr;
            review=Json::array();
            step();
        } else if (op=="act") {
            if (!id || s.terminal || s.actor!=0 || q.at("id")!=id || q.at("event")!=s.history.size())
                throw std::invalid_argument("stale action, refresh state");
            advance(s,parse_action(q.at("action").get<std::string>()),deal.board);
            step();
        } else if (op!="state") throw std::invalid_argument("unknown operation");
        auto j=visible(s);
        j["hands"]={cards(deal.hands[0]),s.terminal && s.folded<0 ? cards(deal.hands[1]) : ""};
        j["id"]=id;
        j["score_bb"]=score/100.;
        j["mode"]=mode;
        j["ai"]=ai;
        if (s.terminal && s.folded<0) j["review"]=review;
        j["net"]=s.terminal?s.payoff(0,deal.hands):0;
        return j;
    }
};

void play(Table& table) {
    Json q={{"op","new"}};
    for (;;) {
        Json r;
        try { r=table.request(q); }
        catch (const std::exception& e) { std::cout<<e.what()<<"\n"; r=table.request({{"op","state"}}); }
        std::cout<<"\n#"<<r["id"]<<"  "<<(r["button"]==0?"BTN":"BB")<<"  "
                 <<r["hands"][0].get<std::string>()<<"  board "<<r["board"]<<"  pot "<<r["pot"]
                 <<"  stacks "<<r["stack"]<<"  actions "<<r["actions"]<<"\n";
        if (r["terminal"]==true)
            std::cout<<"AI "<<r["hands"][1]<<"  net "<<r["net"]<<"  total "
                     <<r["score_bb"]<<" BB. Enter for next hand, q to quit > ";
        else std::cout<<"call "<<r["call"]<<"  legal "<<r["legal"]<<"  raise-to "
                      <<r["min_to"]<<".."<<r["max_to"]<<"  > ";
        std::string a;
        if (!std::getline(std::cin,a) || a=="q") break;
        q={{"op",r["terminal"]==true?"new":"act"},{"id",r["id"]},{"event",r["event"]},{"action",a}};
    }
}
template<class F> void json_lines(F respond) {
    std::string line;
    while (std::getline(std::cin,line)) {
        try {
            if (line.size()>65536) throw std::invalid_argument("request too long");
            std::cout<<respond(Json::parse(line)).dump()<<std::endl;
        } catch (const std::exception& e) {
            std::cout<<Json{{"error",e.what()}}.dump()<<std::endl;
        }
    }
}

Json arguments(int argc,char** argv) {
    Json j=Json::object();
    const std::set<std::string> known={"hand","button","board","actions","seed","mode","wide",
        "model","limit-ms","threads","opponent","deals","old","cfr-python","output","old-model","range","iterations","target","offset"};
    for (int i=2;i<argc;++i) {
        std::string k=argv[i];
        if (!k.starts_with("--") || !known.contains(k.substr(2))) throw std::invalid_argument("bad argument "+k);
        k=k.substr(2);
        if (j.contains(k)) throw std::invalid_argument("repeated --"+k);
        if (k=="wide") { j[k]=true; continue; }
        if (++i==argc) throw std::invalid_argument("value required for --"+k);
        std::string v=argv[i];
        if (k=="actions") {
            j[k]=Json::array();
            std::stringstream ss(v);
            while (std::getline(ss,v,',')) j[k].push_back(v);
        } else if (k=="button" || k=="limit-ms" || k=="threads" || k=="deals" || k=="iterations"
                  || k=="target" || k=="seed" || k=="offset") {
            j[k]=Json::parse(v);
            if (k=="target"? !j[k].is_number() : !j[k].is_number_unsigned())
                throw std::invalid_argument("invalid number for --"+k);
            if (k!="target" && k!="seed" && j[k].get<uint64_t>()>2147483647)
                throw std::invalid_argument("out of bounds --"+k);
        } else j[k]=v;
    }
    return j;
}
Json analyze(Controller& ctrl,const Json& q,Rng& random) {
    const double start=now_ms();
    auto s=decode(q);
    for (const auto& item:q.items()) {
        const auto& k=item.key();
        if (k!="actions" && k!="hand" && k!="button" && k!="board")
            throw std::invalid_argument("unexpected decision field "+k);
    }
    Hand hand=read_hand(s,q);
    ctrl.new_hand();
    auto r=ctrl.choose(s,hand,random).json();
    r["state"]=visible(s);
    r["elapsed_ms"]=now_ms()-start;
    return r;
}

// External dealers keep their own deck. One persistent JSONL stream for
// one table, using the dealer's hand id to scope the policy commitments.
void opponent(const Config& cfg,Rng& rng) {
    Controller player(cfg);
    player.warmup();
    std::string current;
    const std::set<std::string> keys={"id","hand","board","button","actor","pot","stack","bet","actions"};
    json_lines([&](const Json& q) -> Json {
        auto start=now_ms();
        if (!q.is_object() || q.size()!=keys.size()) throw std::invalid_argument("bad opponent fields");
        for (auto& k:keys) if (!q.contains(k)) throw std::invalid_argument("missing field "+k);
        const auto id=q.at("id").get<std::string>();
        if (id.empty() || id.size()>96) throw std::invalid_argument("invalid hand id");
        auto state=decode(q);
        auto hand=read_hand(state,q);
        if (state.terminal || q.at("actor")!=state.actor || q.at("pot")!=state.pot() ||
            q.at("stack")!=Json(state.stack) || q.at("bet")!=Json(state.bet))
            throw std::invalid_argument("dealer and engine disagree on actor or commitments");
        if (id!=current) { player.new_hand(); current=id; }
        auto d=player.choose(state,hand,rng);
        // Never transmit the sampled policy or private cards back to a live UI.
        return {{"id",id},{"event",state.history.size()},{"action",token(d.action)},
                {"source",d.stats.at("source")},{"status",d.stats.at("status")},
                {"ms",now_ms()-start}};
    });
}

// Offline reference mode. Explicitly separate user-supplied priors from
// reconstructed reach probabilities. Sparse files list both seats in order.
Json reference(const Json& q) {
    auto s=decode(q);
    auto hand=read_hand(s,q);
    if (s.terminal || s.street<2) throw std::invalid_argument("solve requires live turn or river");
    Ranges ranges{};
    if (q.contains("range")) {
        std::ifstream input(q.at("range").get<std::string>());
        if (!input) throw std::invalid_argument("missing range file");
        Json file=Json::parse(input);
        if (!file.is_array() || file.size()!=2) throw std::invalid_argument("expected two range objects");
        for (int p:{0,1}) {
            if (!file[p].is_object()) throw std::invalid_argument("range object required");
            for (auto& [h,w]:file[p].items()) {
                auto i=combo(read_hand(s,{{"hand",h}}));
                if (ranges[p][i]!=0) throw std::invalid_argument("duplicate range combo");
                ranges[p][i]=w.get<double>();
            }
        }
    } else for (auto& r:ranges) r.fill(1);
    if (!(ranges[s.actor][combo(hand)]>0)) throw std::invalid_argument("hand absent from actor range");
    bool compatible=false;
    for (int i=0;i<1326;++i) if (ranges[1-s.actor][i]>0 && !blocked(hand_of(i),s.board)
        && !blocked(hand_of(i),{hand[0],hand[1]})) { compatible=true; break; }
    if (!compatible) throw std::invalid_argument("hand has no compatible opponent in supplied range");
    const auto started=now_ms();
    auto result=solve(s,ranges,q.value("limit-ms",2350),q.value("iterations",400),
                      q.value("target",.3),q.value("wide",false));
    if (now_ms()-started>q.value("limit-ms",2350)) result.status="timeout";
    return {{"state",visible(s)},{"scope",q.contains("range")?"supplied_ranges":"uniform_ranges"},
        {"status",result.status},{"iterations",result.iterations},{"gap_pct",result.error_pct},
        {"br_chips",result.br_ev},{"compatible_mass",result.compatible_mass},{"elapsed_ms",now_ms()-started},
        {"policy",result.table.empty()?Json(nullptr):encode(result.table[combo(hand)])}};
}
}
} // namespace hu

int main(int argc,char** argv) try {
    using namespace hu;
    std::string command=argc>1?argv[1]:"help";
    Config cfg;
    if (command=="--worker" && argc==5) {
        cfg.model=argv[3];
        cfg.threads=std::stoi(argv[4]);
        if (std::string(argv[2])=="controller") { cfg.executable=executable(); return coordinator(cfg); }
        return worker(cfg,std::string(argv[2])=="search");
    }
    if (command=="help" || command=="--help") {
        std::cout<<R"(HU100  ·  50/100  ·  10,000 chips  ·  no rake
  hu play                     Local game. f fold, x check, c call, r250 raise to 250
  hu analyze --hand AsKd [--board Kh9h4c --actions r250,c,x]
  hu solve --hand QsJs --board Kh9h4c2sAd --actions r250,c,x,x,x,x [--range FILE]
  hu arena --opponent tag --deals 100 [--old base] [--output FILE]
  hu opponent                 Persistent JSONL opponent for TexasHoldem-Trainer
  hu table                    Local game JSONL with dealer and settlement
  hu batch                    Independent decision JSONL, one public state per line
Options: --mode base|shadow|river|hybrid|defense|plan|robust|multi --seed INTEGER --limit-ms 2850 --threads 2 --wide
Only base is enabled by default. Search modes are research candidates.
Defense considers only river all-in responses. Its gap refers to the pre-jam parent tree.
)";
        return 0;
    }
    auto q=arguments(argc,argv);
    cfg.executable=executable();
    auto root=std::filesystem::path(cfg.executable).parent_path().parent_path();
    if (command=="solve") { std::cout<<reference(q).dump(2)<<"\n"; return 0; }
    auto models=root/".local/models";
    if (root.filename()=="Contents") models=root/"Resources/models";
    cfg.model=q.contains("model")?q.at("model").get<std::string>():pinned_model(models);
    if (command=="arena") cfg.opponent_model=pinned_model(models);
    cfg.mode=q.value("mode","base");
    cfg.limit_ms=q.value("limit-ms",2850);
    cfg.wide=q.value("wide",false);
    cfg.threads=q.value("threads",cfg.mode=="base"?2:4);
    uint64_t seed=q.value("seed",entropy());
    Rng rng(seed);
    if (command=="arena") return arena(cfg,q);
    if (command=="opponent") { opponent(cfg,rng); return 0; }
    if (command=="table" || command=="play") {
        Table t(cfg,seed);
        if (command=="play") play(t);
        else json_lines([&](const auto& j){return t.request(j);});
    } else if (command=="batch" || command=="analyze") {
        Controller ctrl(cfg);
        ctrl.warmup();
        if (command=="batch") json_lines([&](const auto& j){return analyze(ctrl,j,rng);});
        else {
            Json state=Json::object();
            for (auto k:{"hand","button","board","actions"}) if (q.contains(k)) state[k]=q.at(k);
            std::cout<<analyze(ctrl,state,rng).dump(2)<<"\n";
        }
    } else throw std::invalid_argument("unknown command, use hu help");
    return 0;
} catch (const std::exception& e) {
    std::cerr<<"hu: "<<e.what()<<"\n";
    return 1;
}
