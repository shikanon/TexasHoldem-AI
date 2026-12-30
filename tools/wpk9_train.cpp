// Sparse preflop external sampling, one traverser per deal. Continue every
// branch to net chip settlement with the frozen v4 postflop policy.
#include "wpk9_train_checkpoint.hpp"
#include <charconv>
#include <optional>
#include <set>
#include <iostream>

namespace {
using namespace multi;
using bp::Dist;
using fine::Key;
struct Record { Dist regret{},sum{}; unsigned n=0; };
struct Change { Key key; Dist policy,delta; double reach; };
struct Train {
    int panel, opponent_open_to;
    Fees fees;
    hu::Rng rng;
    std::unordered_map<Key,Record> rows;
    std::array<std::array<double,9>,4> value{};
    std::array<int,9> classes{};
    Chips rank{};
    std::vector<Change> pending;
    int hero=0;
    Train(int k,unsigned seed,int size):panel(k),opponent_open_to(size),
        fees{k%3==0 ? FeeMode::FlopOnly : k%3==1 ? FeeMode::EveryHand : FeeMode::Fixed100,
             Rounding::Floor,Allocation::Proportional},rng(hu::derive(seed,k)) {}

    double walk(const Betting& s,bp::Path path,fine::Opening opening,double reach) {
        if (!s.live[hero]) return -s.paid[hero];
        if (s.done()) return settle(s,s.button(),6,fees,rank).net[hero];
        const int actor=s.actor, id=classes[actor];
        const double strength=s.street ? value[s.street][actor] : bp::percentile(id,s.live.count());
        auto row=bp::lookup(s,path,strength,fees,panel);
        auto& d=row.choice;
        const Key code=fine::key(s,path,opening,id,d);
        auto& p=row.prob;
        if (code) {
            const auto it=rows.find(code);
            if (it!=rows.end()) {
                const auto& r=it->second;
                d.prior=p;
                p=bp::blend(d,r.regret,.95*r.n/(r.n+6.));
            }
        }
        const auto child=[&](int i) {
            auto action=d.moves[i];
            // Optional frozen sizing intervention. Only a sampled opponent
            // raises first in at this size. Keep the traverser's actual menu
            // and the other players' fold/call/raise probabilities unchanged.
            if (opponent_open_to && actor!=hero && !s.street && !path.raises && !path.flats &&
                action.kind==hu::Kind::Raise)
                action.to=std::clamp(opponent_open_to,s.min_to(),s.max_to());
            Betting t=s;
            t.act(actor,action);
            return walk(t,path.next(action,t.street!=s.street),
                        opening.next(actor,s.button(),action),reach*(actor==hero ? p[i] : 1.));
        };
        if (actor!=hero || !code) {
            double u=double(rng()>>11)*0x1p-53;
            int last=1;
            for (int i=0;i<4;++i) if (p[i]>0) {
                last=i;
                if ((u-=p[i])<0) break;
            }
            return child(last);
        }
        Dist v{};
        double mean=0;
        for (int i=0;i<4;++i) if (p[i]>0) mean+=p[i]*(v[i]=child(i));
        for (int i=0;i<4;++i) if (p[i]>0) v[i]-=mean;
        pending.push_back({code,p,v,reach});
        return mean;
    }
    void run(unsigned it) {
        Start start{{},{},8,3,6,panel<3 ? 3 : 6};
        start.dealt.set();
        std::array<int,52> cards{};
        std::iota(cards.begin(),cards.end(),0);
        for (int j=0;j<23;++j) {
            const std::uint64_t n=52-j;
            auto x=rng();
            while (x<(-n)%n) x=rng();
            std::swap(cards[j],cards[j+x%n]);
        }
        hu::Board board(cards.begin()+18,cards.begin()+23);
        // 9 and 8 are coprime, so each position sees every stack stratum.
        constexpr int depth[]{600,120,600,300,600,1200,600,600};
        start.stack.fill(depth[it%8]);
        for (int i=0;i<9;++i) {
            const hu::Hand h{cards[2*i],cards[2*i+1]};
            classes[i]=bp::hand_id(h);
            rank[i]=hu::rank7(h,board);
            for (int st=1;st<=3;++st)
                value[st][i]=bp::post_value(h,{board.begin(),board.begin()+st+2});
        }
        hero=it%9;
        walk(Betting(start),{},{},1.);
        // Freeze the policy for all counterfactual branches of this deal.
        for (const auto& u:pending) {
            auto& r=rows[u.key];
            ++r.n;
            for (int j=0;j<4;++j) {
                r.regret[j]+=u.delta[j];
                r.sum[j]+=u.reach*u.policy[j];
            }
        }
        pending.clear();
    }
    std::vector<fine::Packed> pack() const {
        std::vector<fine::Packed> out;
        for (const auto& [code,r]:rows) {
            const double z=std::accumulate(r.sum.begin(),r.sum.end(),0.);
            if (r.n<fine::min_support || z<=0) continue;
            fine::Packed entry{code,r.n};
            double acc=0;
            for (int j=0;j<3;++j) {
                acc+=r.sum[j];
                entry[2+j]=Key(std::lround(65535*acc/z));
            }
            out.push_back(entry);
        }
        std::sort(out.begin(),out.end());
        return out;
    }
};
unsigned number(std::string_view v) {
    unsigned n;
    const auto end=v.data()+v.size();
    const auto [p,ec]=std::from_chars(v.data(),end,n);
    if (ec!=std::errc{} || p!=end) throw std::invalid_argument("expected uint32");
    return n;
}
}
int main(int argc,char** argv) try {
    using hu::Json;
    unsigned deals=65536,seed=71001;
    unsigned opponent_open_to=0;
    unsigned previous=0;
    std::string path,resume,save;
    std::set<std::string> flags;
    for (int i=1;i<argc;i+=2) {
        const std::string flag=argv[i];
        if (i+1==argc) throw std::invalid_argument("missing flag value");
        if (!flags.insert(flag).second || !*argv[i+1])
            throw std::invalid_argument("empty or duplicate flag");
        if (flag=="--deals") deals=number(argv[i+1]);
        else if (flag=="--seed") seed=number(argv[i+1]);
        else if (flag=="--opponent-open-to") opponent_open_to=number(argv[i+1]);
        else if (flag=="--resume") resume=argv[i+1];
        else if (flag=="--checkpoint") save=argv[i+1];
        else if (flag=="--output") path=argv[i+1];
        else throw std::invalid_argument("unknown trainer flag");
    }
    if (path.empty() || deals<4096 || (opponent_open_to && (opponent_open_to<12 || opponent_open_to>127)))
        throw std::invalid_argument("wpk9_train [--deals N>=4096] [--seed UINT32] [--opponent-open-to 12..127] [--resume OLD.bin] [--checkpoint NEW.bin] --output NEW_FILE.json");
    if (std::filesystem::exists(path) || (!save.empty() &&
        (std::filesystem::exists(save) || std::filesystem::weakly_canonical(path)==std::filesystem::weakly_canonical(save))))
        throw std::invalid_argument("output already exists or paths collide");
    const auto start=hu::now_ms();
    std::optional<checkpoint::Reader> input;
    std::optional<checkpoint::Writer> output;
    if (!resume.empty()) {
        input.emplace(resume);
        if ((flags.contains("--seed") && input->seed!=seed) ||
            (flags.contains("--opponent-open-to") && input->opening!=opponent_open_to))
            throw std::invalid_argument("resume parameters differ from checkpoint");
        if (!flags.contains("--deals") || input->deals>=deals)
            throw std::invalid_argument("resume requires a larger --deals total");
        seed=input->seed;
        opponent_open_to=input->opening;
        previous=input->deals;
    }
    if (!save.empty()) output.emplace(save,seed,deals,opponent_open_to);
    fine::Checksum checksum(seed,deals);
    Json panels=Json::array();
    for (int i=0;i<6;++i) {
        Train trainer(i,seed,int(opponent_open_to));
        if (input) input->panel(trainer);
        for (unsigned j=previous;j<deals;++j) trainer.run(j);
        if (output) output->panel(trainer);
        auto packed=trainer.pack();
        if (packed.empty()) throw std::runtime_error("no supported rows");
        checksum.add(i);
        for (auto row:packed) for (auto x:row) checksum.add(x);
        panels.push_back({{"panel",i},{"rows",packed}});
        std::cerr<<"panel "<<i<<" deals "<<deals<<" supported "<<packed.size()
                 <<" observed "<<trainer.rows.size()<<"\n";
    }
    if (input) input->finish();
    Json manifest={{"format",fine::format},{"seed",seed},{"deals_per_panel",deals},
                   {"checksum",checksum.str()}};
    auto result=manifest;
    result["panels"]=std::move(panels);
    const auto data=result.dump()+"\n";
    checkpoint::Output artifact(path);
    artifact.write(data.data(),data.size());
    if (output) {
        output->finish();
        manifest["checkpoint"]=save;
        manifest["checkpoint_checksum"]=output->checksum.str();
    }
    artifact.publish();
    if (input) manifest["resume"]=resume;
    manifest["previous_deals_per_panel"]=previous;
    manifest["added_deals_per_panel"]=deals-previous;
    manifest["output"]=path;
    manifest["opponent_open_to"]=opponent_open_to;
    manifest["elapsed_ms"]=hu::now_ms()-start;
    std::cout<<manifest.dump()<<"\n";
} catch (const std::exception& e) {
    std::cerr<<e.what()<<"\n";
    return 1;
}
