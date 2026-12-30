#include "wpk9_v2/simulation.hpp"
#include <atomic>
#include <iostream>
#include <filesystem>
#include <thread>
#include <charconv>

using namespace wpk2::sim;
using namespace wpk2;
namespace fs=std::filesystem;
namespace {
int integer(const char* t,int low,int high) {
    int x=0;
    auto end=t+std::char_traits<char>::length(t);
    auto [p,e]=std::from_chars(t,end,x);
    if(p!=end||e!=std::errc{}||x<low||x>high)throw std::invalid_argument("bad integer");
    return x;
}
struct Job {
    fs::path dir;
    int n,seeds,prob,shards;
    std::vector<Model> models;
    bool red=false;
    int fee=-1,repeat=1,ante=0;
    bool balanced=false,post=false,ordinary=false;
    std::atomic_int next=0,total=0;
    // Resample only the part of the board that is unknown at this decision.
    // All nine private hands stay fixed. Each realization is matched across
    // legal actions. Expected downside is averaged BEFORE aggregation.
    Row labels(Deal& d,const Betting& s,const Trace& tr,const Roster& trial,
               int panel,Stream& samples)const {
        Row r=targets(d,s,tr,trial,panel);
        if(repeat==1)return r;
        Deal next=d;
        auto& board=next.board[3];
        int known=s.street?s.street+2:0;
        uint64_t occupied=0;
        for(auto h:d.hole)for(int c:h)occupied|=1ull<<c;
        for(int k=0;k<known;++k)occupied|=1ull<<board[k];
        r.extra={};
        auto add=[&](const Row& value){
            for(int k=0;k<actions;++k)r.extra[k]+=std::max(0.f,-value.y[k]);
        };
        add(r);
        for(int i=1;i<repeat;++i){
            auto used=occupied;
            for(int j=known;j<5;++j){
                int c;
                do{c=samples.index(52);}while(used&(1ull<<c));
                board[j]=c;
                used|=1ull<<c;
            }
            for(int st=s.street+1;st<=3;++st){
                if(st<3)next.board[st].assign(board.begin(),board.begin()+st+2);
                for(auto& x:next.cache[st])x.reset();
            }
            if(known<5)for(int n=0;n<9;++n)next.rank[n]=hu::rank7(next.hole[n],board);
            next.random=samples.next();
            auto row=targets(next,s,tr,trial,panel);
            add(row);
            for(int k=0;k<actions;++k)r.y[k]+=row.y[k];
        }
        for(int k=0;k<actions;++k){r.y[k]/=repeat;r.extra[k]/=repeat;}
        r.extra[5]=repeat;
        return r;
    }
    void run(int index) {
        Stream stream{mix(uint64_t(seeds)<<32|unsigned(index))};
        Stream samples{mix(stream.x^0xc87d9200d2f76ull)};
        const auto name=dir/("part-"+std::to_string(index)+".bin");
        const auto tmp=name.string()+".partial";
        if(fs::exists(name))throw std::runtime_error("training data exists");
        std::ofstream out(tmp,std::ios::binary);
        out.exceptions(std::ios::badbit|std::ios::failbit);
        std::array<int,4> counts{};
        for(int it=0;it<n;++it) {
            int panel=stream.index(10);
            panel=panel>=6?(panel==9?3:0):panel;
            if(fee>=0)panel=(stream.index(2)?3:0)+fee;
            if(ordinary&&panel%3==2)panel-=1+stream.index(2);
            if(ante)panel=(ante==6?3:0)+panel%3;
            Start start{{},{},stream.index(9),3,6,panel<3?3:6};
            start.dealt.set();
            // Vary absolute and relative stacks. Training does not use
            // evaluation position IDs, future hands, lineups or log files.
            int depth=stream.index(8);
            int common=depth<5?600:depth==5?300:depth==6?1200:150;
            bool mixed=stream.unit()<.67;
            Roster table;
            const double share=prob==0?0:clip(float(prob*.01+.55*(stream.unit()-.5)),0.f,1.f);
            const int environment=balanced?stream.index(6):0;
            for(int i=0;i<9;++i) {
                start.stack[i]=!mixed?common:std::max(12,int(common*(.22+stream.unit()*2.42)));
                if(mixed && stream.unit()<.19)start.stack[i]=12+stream.index(207);
                table[i]=random_player(stream,models,share);
                if(balanced){
                    // Vary the mix at the table level as well as per player.
                    // No samples from external benchmarks or live players.
                    auto& a=table[i];
                    if(a.style==3){
                        a.model=&models[stream.index(int(models.size()))];
                        a.temp=a.model->tuning.temperature*(.6+stream.unit()*1.6);
                    }else if(a.style==0){
                        if(environment==1||environment==2) {
                            a.loose-=.075f; a.stick*=.85f;
                            a.bluff*=.58f; a.aggression*=.83f;
                        }else if(environment==3){
                            a.stick+=.28f; a.aggression*=.6f;
                            a.bluff*=.3f; a.loose+=.12f;
                        }else if(environment==4){
                            a.bluff+=.06f; a.aggression=std::min(.98f,a.aggression+.19f);
                            a.size+=.22f;
                        }
                    }
                }
                if(red&&stream.unit()<.87)table[i].style=stream.index(3)==0?2:1;
            }
            Deal d(stream.next());
            Trace tr;
            Betting s(start);
            while(!s.done()){
                // No filtering on outcomes. Probe recurring public branches
                // more densely than first-in decisions. Endgame data include
                // calls even when raising is closed.
                const auto& t=tr.path.st[s.street];
                float sample=s.street?.58f: t.raises>=2?.45f:t.raises?.228f:.153f;
                if(post)sample=s.street?.86f:t.raises>=2?.13f:.028f;
                if(stream.unit()<sample) {
                    auto trial=table;
                    if(!models.empty()){
                        auto& a=trial[s.actor];
                        a.style=3;a.model=&models.back();
                        a.temp=a.model->tuning.temperature;
                    }
                    const auto r=labels(d,s,tr,trial,panel,samples);
                    out.write(reinterpret_cast<const char*>(&r),sizeof(r));
                    ++counts[s.street];
                }
                auto move=decide(d,s,tr,table,panel);
                // Visit alternative sizes and underrepresented postflop
                // states without assigning the actor knowledge of the deal.
                if(stream.unit()<(s.street?.042:.044)){
                    Menu m(s,tr.path,panel);
                    int k=stream.index(100)<59?0:1+stream.index(4);
                    if(m.ok[k])move=m.move[k];
                }
                tr.act(s,move);
            }
        }
        out.close();
        fs::rename(tmp,name);
        int size=std::accumulate(counts.begin(),counts.end(),0);
        total+=size;
        std::cerr<<"part "<<index<<" rows "<<size<<" pre "<<counts[0]<<" flop "<<counts[1]
                 <<" turn "<<counts[2]<<" river "<<counts[3]<<"\n";
    }
};
}
int main(int argc,char** argv)try{
    if(argc<7)throw std::invalid_argument("usage: wpk2_deals NEW_DIR seed hands_per_part parts jobs network_percent [--red] [--fee=0|1|2] [--repeat=N] [--balanced] [--post] [--ordinary] [--ante=3|6] [snapshot ...]");
    Job j;
    j.dir=argv[1];j.seeds=integer(argv[2],1,2147483647);j.n=integer(argv[3],1,10000000);
    j.shards=integer(argv[4],1,512);
    int jobs=integer(argv[5],1,16);
    j.prob=integer(argv[6],0,100);
    for(int i=7;i<argc;++i) {
        if(std::string_view(argv[i])=="--red")j.red=true;
        else if(std::string_view(argv[i]).starts_with("--fee="))j.fee=integer(argv[i]+6,0,2);
        else if(std::string_view(argv[i]).starts_with("--repeat="))j.repeat=integer(argv[i]+9,1,16);
        else if(std::string_view(argv[i])=="--balanced")j.balanced=true;
        else if(std::string_view(argv[i])=="--post")j.post=true;
        else if(std::string_view(argv[i])=="--ordinary")j.ordinary=true;
        else if(std::string_view(argv[i]).starts_with("--ante="))j.ante=integer(argv[i]+7,3,6);
        else j.models.emplace_back(argv[i]);
    }
    if((j.ordinary&&j.fee==2)||j.ante%3)throw std::invalid_argument("inconsistent room settings");
    if(j.prob&&j.models.empty())throw std::invalid_argument("missing snapshots");
    if(!fs::create_directories(j.dir))throw std::invalid_argument("use a new dataset directory");
    std::atomic_bool fail=false;
    std::vector<std::thread> threads;
    for(int i=0;i<jobs;++i)threads.emplace_back([&]{
        try{
            while(!fail){
                int idx=j.next++;
                if(idx>=j.shards)break;
                j.run(idx);
            }
        }catch(const std::exception& e){fail=true;std::cerr<<e.what()<<"\n";}
    });
    for(auto& t:threads)t.join();
    if(fail)return 1;
    std::cout<<"{\"hands\":"<<int64_t(j.n)*j.shards<<",\"rows\":"<<j.total<<",\"seed\":"<<j.seeds<<"}\n";
}catch(const std::exception& e){std::cerr<<e.what()<<'\n';return 1;}
