// Offline data for the public-history likelihood model. A row observes the
// acting seat's current view only, before its move. No payoff, future cards,
// match files, external agent decisions or showdown filtering.
#include "wpk9_v2/simulation.hpp"
#include <atomic>
#include <charconv>
#include <filesystem>
#include <iostream>
#include <thread>

using namespace wpk2;
using namespace wpk2::sim;
namespace fs=std::filesystem;
namespace {
int integer(const char* s,int lo,int hi) {
    int x=0;
    auto end=s+std::char_traits<char>::length(s);
    auto [p,e]=std::from_chars(s,end,x);
    if(p!=end||e!=std::errc{}||x<lo||x>hi)throw std::invalid_argument("bad argument");
    return x;
}
struct Example {
    Vector x;
    std::array<float,6> target{},legal{};
    std::array<float,4> info{};
};
static_assert(sizeof(Example)==512);
// Continuous off-grid sizes are projected to their two nearest actions on
// log(pot-relative increment). A single legal all-in stays a point mass.
Example encode(const Betting& s,const Path& p,const Cards& v,int panel,int style,Action a) {
    const Menu m(s,p,panel);
    Example row{features(s,p,v,m,panel)};
    for(int k=0;k<=fold;++k)row.legal[k]=k==0||m.ok[k];
    row.info={float(style==3),float(s.street),float(panel),float(s.call())};
    if(a.kind==Kind::Fold)row.target[fold]=1;
    else if(a.kind!=Kind::Raise)row.target[0]=1;
    else {
        int left=0;
        for(int k=1;k<actions;++k)if(m.ok[k]){
            if(m.move[k].to>=a.to){
                if(left==0)row.target[k]=1;
                else {
                    auto scale=[&](int to){return std::log(float(to-m.price)/m.pot+.1f);};
                    float z=scale(m.move[left].to);
                    float f=clip((scale(a.to)-z)/(scale(m.move[k].to)-z));
                    row.target[left]=1-f;
                    row.target[k]=f;
                }
                return row;
            }
            left=k;
        }
        if(!left)throw std::logic_error("no raise");
        row.target[left]=1;
    }
    return row;
}
struct Generator {
    fs::path dir;
    std::vector<Model> snapshots;
    int deals,seed,parts;
    bool balanced=false;
    std::atomic_int next=0;
    std::atomic<int64_t> count=0;
    void run(int part) {
        Stream rng{mix((uint64_t(seed)<<32)|unsigned(part))};
        fs::path name=dir/("part-"+std::to_string(part)+".bin");
        const auto tmp=name.string()+".partial";
        std::ofstream out(tmp,std::ios::binary);
        out.exceptions(std::ios::badbit|std::ios::failbit);
        int n=0;
        for(int hand=0;hand<deals;++hand){
            int panel=rng.index(10);
            if(panel>=6)panel=panel==9?3:0;
            Start init{{},Seats(511),rng.index(9),3,6,panel<3?3:6};
            int common=std::array{120,300,600,600,600,600,900,1500}[rng.index(8)];
            Roster table;
            double share=.09+.73*rng.unit();
            bool equal=rng.index(5)==0;
            int style=balanced?rng.index(8):-1;
            for(int i=0;i<9;++i){
                init.stack[i]=equal?common:(rng.index(5)?int(common*(.35+2.6*rng.unit())):12+rng.index(205));
                auto& seat=table[i];
                seat=random_player(rng,{},0);
                if(rng.unit()<share){
                    seat.style=3;
                    seat.model=&snapshots[rng.index(int(snapshots.size()))];
                    seat.temp=seat.model->tuning.temperature*(.68f+1.25f*rng.unit());
                }else if(balanced&&seat.style==0){
                    // Counterfactual fields include both passive pools and
                    // higher-pressure tables with wide, unusual raise sizes.
                    if(style<3) {
                        seat.loose=std::max(-.105f,seat.loose-.125f);
                        seat.stick*=.81f;
                        seat.bluff*=.45f;
                    }else if(style==3){
                        seat.stick*=1.12f;
                        seat.loose+=.08f;
                        seat.aggression*=.46f;
                        seat.bluff*=.27f;
                    }else if(style==4||style==5){
                        seat.bluff*=.72f;
                        seat.size=std::array<float,4>{.20f,.45f,.82f,1.5f}[rng.index(4)];
                        seat.aggression=std::min(.98f,seat.aggression+.12f);
                    }
                }
            }
            Deal d(rng.next());
            Betting s(init);
            Trace t;
            while(!s.done()){
                const int a=s.actor;
                const float prob=s.street?1:t.path.st[0].raises>=2?.92f:t.path.st[0].raises?.48f:.26f;
                const bool observe=rng.unit()<prob;
                auto move=decide(d,s,t,table,panel);
                if(observe) {
                    const auto row=encode(s,t.path,d.cards(s),panel,table[a].style,move);
                    out.write(reinterpret_cast<const char*>(&row),sizeof(row));
                    ++n;
                }
                // Exploration is applied only to transitions after recording
                // the actual policy. It is never a supervised target.
                if(rng.unit()<.035){
                    Menu m(s,t.path,panel);
                    int k=rng.index(2)?0:1+rng.index(4);
                    if(m.ok[k])move=m.move[k];
                }
                t.act(s,move);
            }
        }
        out.close();
        fs::rename(tmp,name);
        count+=n;
        std::cerr<<"part "<<part<<" rows "<<n<<'\n';
    }
};
}
int main(int argc,char** argv)try {
    if(argc<7)throw std::invalid_argument("usage: wpk2_actions NEW_DIR seed deals_per_shard shards jobs [--balanced] snapshots...");
    Generator gen;
    gen.dir=argv[1];
    gen.seed=integer(argv[2],1,2147483647);
    gen.deals=integer(argv[3],1,1000000);
    gen.parts=integer(argv[4],2,500);
    int jobs=integer(argv[5],1,16);
    for(int i=6;i<argc;++i){
        if(std::string_view(argv[i])=="--balanced")gen.balanced=true;
        else gen.snapshots.emplace_back(argv[i]);
    }
    if(gen.snapshots.empty())throw std::invalid_argument("missing snapshots");
    if(!fs::create_directories(gen.dir))throw std::invalid_argument("use a fresh directory");
    std::atomic_bool failed=false;
    std::vector<std::thread> pool;
    for(int i=0;i<jobs;++i)pool.emplace_back([&]{
        try {
            while(!failed){
                int part=gen.next++;
                if(part>=gen.parts)break;
                gen.run(part);
            }
        }catch(const std::exception& e){failed=true;std::cerr<<e.what()<<'\n';}
    });
    for(auto& t:pool)t.join();
    if(failed)return 1;
    std::cout<<"{\"hands\":"<<gen.parts*gen.deals<<",\"rows\":"<<gen.count<<",\"seed\":"<<gen.seed<<"}\n";
}catch(const std::exception& e){std::cerr<<e.what()<<'\n';return 1;}
