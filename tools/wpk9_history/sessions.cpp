// Longitudinal synthetic action likelihood data. A player's context stays
// fixed throughout the hand and is updated *after* that hand ends.
#include "wpk9_history/style.hpp"
#include "wpk9_v2/simulation.hpp"
#include <charconv>
#include <filesystem>
#include <atomic>
#include <thread>
#include <iostream>

namespace fs=std::filesystem;
namespace {
using namespace wpk2;
using namespace wpk2::sim;
using namespace wpk2::history;
int num(const char* s,int lo,int hi){
    int n;
    auto end=s+std::char_traits<char>::length(s);
    auto [p,ec]=std::from_chars(s,end,n);
    if(ec!=std::errc{}||p!=end||n<lo||n>hi)throw std::invalid_argument("bad integer");
    return n;
}
struct RowData {
    Vector x;
    Probs target{},legal{};
    std::array<float,4> info{};
    Style history{};
};
static_assert(sizeof(RowData)==152*sizeof(float));
Probs encode(const Menu& m,Action a){
    Probs y{};
    if(a.kind!=Kind::Raise)y[a.kind==Kind::Fold?fold:0]=1;
    else{
        int prev=0;
        for(int j=1;j<actions;++j)if(m.ok[j]){
            if(m.move[j].to>=a.to){
                if(!prev)y[j]=1;
                else{
                    auto x=[&](int to){return std::log(double(to-m.price)/m.pot+.1);};
                    double lo=x(m.move[prev].to);
                    y[j]=clip((x(a.to)-lo)/(x(m.move[j].to)-lo));
                    y[prev]=1-y[j];
                }
                return y;
            }
            prev=j;
        }
        if(!prev)throw std::logic_error("illegal raise observation");
        y[prev]=1;
    }
    return y;
}
struct Session {
    fs::path out;
    int seed,parts,episodes,hands;
    std::vector<Model> models;
    std::atomic<int> next{};
    std::atomic<long long> total{},changes{};
    void run(int part) {
        Stream rng{mix((uint64_t(seed)<<32)|unsigned(part))};
        Stream sample{mix(rng.x^0x9aa0912d73bll)};
        const auto final=out/("part-"+std::to_string(part)+".bin");
        std::ofstream f(final.string()+".partial",std::ios::binary);
        f.exceptions(std::ios::failbit|std::ios::badbit);
        int rows=0,swaps=0;
        for(int j=0;j<episodes;++j){
            const int id=rng.index(10);
            const int panel=id>=6?0:id;
            const double share=.10+.75*rng.unit();
            const int btn=rng.index(9);
            Roster roster;
            std::array<Counter,9> previous;
            auto fresh=[&]{
                auto a=random_player(rng,models,share);
                if(a.style==3){
                    a.model=&models[rng.index(int(models.size()))];
                    a.temp=a.model->tuning.temperature*(.66+1.12*rng.unit());
                }else if(a.style==0)switch(rng.index(9)){
                    case 0: case 1:a.stick*=.81;a.bluff*=.46;a.loose-=.12;break;
                    case 2:a.loose+=.14;a.aggression*=.39;a.stick+=.22;break;
                    case 3:a.bluff+=.25;a.aggression=.95;a.size=1.3;break;
                    default:break;
                }
                return a;
            };
            for(auto& a:roster)a=fresh();
            for(int iter=0;iter<hands;++iter){
                Start init{{},Seats(511),(btn+iter)%9,3,6,panel<3?3:6};
                int common=std::array{120,300,600,600,600,600,900,1500}[rng.index(8)];
                bool fixed=!rng.index(4);
                for(int i=0;i<9;++i){
                    init.stack[i]=fixed?common:rng.index(6)?int(common*(.32+2.6*rng.unit())):12+rng.index(196);
                    if(iter&&rng.unit()<.0055){roster[i]=fresh();++swaps;}
                }
                Deal d(rng.next());
                Trace tr{};
                Betting s(init);
                std::array<Counter,9> now;
                while(!s.done()){
                    int k=s.actor;
                    auto& path=tr.path.st[s.street];
                    auto move=decide(d,s,tr,roster,panel);
                    bool raise=move.kind==Kind::Raise;
                    Menu m(s,tr.path,panel);
                    // Selection is independent of the sampled action.
                    double keep=s.street?(s.live.count()==2?1:.61):path.raises?.38:.13;
                    if(sample.unit()<keep){
                        RowData e{features(s,tr.path,d.cards(s),m,panel)};
                        for(int a=0;a<=fold;++a)e.legal[a]=a==0||m.ok[a];
                        e.target=encode(m,move);
                        e.info={float(roster[k].style==3),float(s.street),float(iter),float(s.live.count())};
                        e.history=previous[k].features();
                        f.write(reinterpret_cast<const char*>(&e),sizeof(e));
                        ++rows;
                    }
                    now[k].record(s.street,!tr.per_seat[k],!path.raises&&!path.flats,path.raises,
                        !m.call,raise,raise||move.kind==Kind::Call,move.kind==Kind::Fold,
                        raise?double(move.to-m.price)/m.pot:0.);
                    tr.act(s,move);
                }
                for(int i=0;i<9;++i)previous[i].commit(now[i]);
            }
        }
        f.close();
        fs::rename(final.string()+".partial",final);
        total+=rows; changes+=swaps;
        std::cerr<<"shard "<<part<<" rows "<<rows<<"\n";
    }
};
}
int main(int argc,char** argv)try{
    if(argc<8)throw std::runtime_error("sessions DIR SEED PARTS EPISODES HANDS JOBS MODEL ...");
    Session job;
    job.out=argv[1];
    job.seed=num(argv[2],1,2147483647);
    job.parts=num(argv[3],1,300);
    job.episodes=num(argv[4],1,5000);
    job.hands=num(argv[5],1,500);
    int n=num(argv[6],1,12);
    for(int i=7;i<argc;++i)job.models.emplace_back(argv[i]);
    if(!fs::create_directories(job.out))throw std::invalid_argument("use a new path");
    std::vector<std::thread> pool;
    std::atomic<bool> fail=false;
    for(int j=0;j<n;++j)pool.emplace_back([&]{
        try{
            while(!fail){
                int p=job.next++;
                if(p>=job.parts)return;
                job.run(p);
            }
        }catch(const std::exception& e){std::cerr<<e.what()<<'\n';fail=true;}
    });
    for(auto& j:pool)j.join();
    if(fail)return 1;
    std::cout<<"{\"hands\":"<<int64_t(job.parts)*job.episodes*job.hands<<",\"rows\":"<<job.total
             <<",\"switches\":"<<job.changes<<"}\n";
}catch(const std::exception& e){std::cerr<<e.what()<<"\n";return 1;}

