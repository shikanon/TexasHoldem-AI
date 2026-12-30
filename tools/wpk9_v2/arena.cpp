// Fast independent development pool. The final scorecard always uses the
// separate Node/Trainer referee, including external agents and ledger checks.
#include "wpk9_v2/policy.hpp"
#include "wpk9_v2/simulation.hpp"
#include <nlohmann/json.hpp>
#include <atomic>
#include <iostream>
#include <map>
#include <thread>

namespace {
using Json=nlohmann::ordered_json;
using namespace wpk2;
using namespace wpk2::sim;
using Names=std::vector<std::string>;
void require(bool b){if(!b)throw std::invalid_argument("invalid arena settings");}
struct Seat {
    const Model* net=nullptr;
    Player base{};
    Action step(Deal& d,const Betting& s,const Trace& t,int panel)const{
        const double u=d.draw(s,t);
        if(!net)return base.decide(s,t.path,panel,d.hole[s.actor],d.board[s.street],nullptr,u);
        Advice v(*net,s,t.path,d.hole[s.actor],d.board[s.street],panel);
        return v.menu.move[choose(v.prob,u)];
    }
};
struct Record {
    int chips=0,hands=0,play=0,raise=0,topups=0,won=0,sd=0;
    int fees=0,folds=0,deep=0,shortstack=0;
    Json row()const{return Json::array({chips,hands,play,raise,topups,won,sd,fees,folds,deep,shortstack});}
};
struct Task{
    std::map<std::string,Model> nets;
    int blocks=0,rotations=0,hands=0,seed=0;
    std::array<int,9> depths{};
    bool reset=false;
    std::vector<int> rooms;
    std::vector<Names> lineups;
    Names labels,arms;
    explicit Task(const Json& cfg){
        seed=cfg.at("seed"); blocks=cfg.at("blocks"); rotations=cfg.value("rotations",9);
        hands=cfg.value("hands",100); reset=cfg.value("reset",false);
        rooms=cfg.at("rooms").get<std::vector<int>>();
        require(seed>0&&blocks>=1&&blocks<=50000&&rotations>=1&&rotations<=9&&hands>=1&&hands<=500);
        for(auto i:rooms)rules(i);
        require(!rooms.empty());
        depths.fill(100);
        if(cfg.contains("depths")){
            require(cfg.at("depths").size()==9);
            depths=cfg.at("depths").get<decltype(depths)>();
        }
        for(auto x:depths)require(x>=2&&x<=2000);
        for(auto& [k,v]:cfg.at("models").items())nets.try_emplace(k,v.get<std::string>());
        for(auto& [k,v]:cfg.at("tables").items()){
            labels.push_back(k);lineups.push_back(v.get<Names>());require(v.size()==8);
        }
        arms=cfg.at("arms").get<Names>();
        require(!lineups.empty()&&!arms.empty());
    }
    Seat seat(const std::string& id,Stream& rng)const{
        if(nets.contains(id))return Seat{&nets.at(id)};
        Seat s;
        auto& p=s.base;
        if(id=="v4")p.style=1;
        else if(id=="prior")p.style=2;
        else if(id=="random")p=random_player(rng,{},0);
        else if(id=="tight")p={0,-.08f,.72f,.74f,.093f,.70f};
        else if(id=="sticky")p={0,.33f,.19f,1.78f,.016f,.32f};
        else if(id=="loose")p={0,.28f,.89f,1.30f,.28f,1.04f};
        else if(id=="polar")p={0,-.028f,.94f,1.08f,.11f,1.56f};
        else throw std::invalid_argument("unknown player "+id);
        return s;
    }
    Record session(int panel,const Names& lineup,int block,int rot,const std::string& id)const {
        const uint64_t address=mix((uint64_t(seed)<<32)+block);
        Stream roster{mix(address^5387284)};
        std::array<Seat,9> seats;
        const int hero=(2+rot)%9;
        Chips initial{};
        for(int i=1;i<9;++i) {
            int j=(hero+i)%9;
            seats[j]=seat(lineup[(block+i-1)%8],roster);
            initial[j]=depths[i]*6;
        }
        seats[hero]=seat(id,roster); initial[hero]=depths[0]*6;
        Chips stack=initial;
        int ante=panel<3?3:6;
        Record score;
        for(int k=0;k<hands;++k) {
            int button=(k+8)%9;
            for(int i=0;i<9;++i){
                const int pos=position(i,button);
                if(reset)stack[i]=initial[i];
                if(stack[i]<ante+(pos==7?3:pos==8?6:0)){
                    stack[i]=initial[i];
                    score.topups+=i==hero;
                }
            }
            Deal d(mix(address+uint64_t(k)));
            Betting s({stack,Seats(511),button,3,6,ante});
            Trace t;
            bool play=false,raise=false;
            while(!s.done()){
                Action move=seats[s.actor].step(d,s,t,panel);
                if(s.actor==hero&&!s.street){
                    play|=move.kind==Kind::Call||move.kind==Kind::Raise;
                    raise|=move.kind==Kind::Raise;
                }
                t.act(s,move);
            }
            auto result=settle(s,button,6,rules(panel),d.rank);
            int net=result.net[hero];
            ++score.hands; score.chips+=net; score.fees+=result.fee;
            score.play+=play; score.raise+=raise;score.won+=net>0;
            score.sd+=s.live[hero]&&s.live.count()>1; score.folds+=!s.live[hero];
            score.deep+=stack[hero]>900; score.shortstack+=stack[hero]<300;
            stack=result.next_stack;
        }
        return score;
    }
    Json run(int jobs) const {
        Json results=Json::array();
        const int size=blocks*rotations;
        for(int room:rooms)for(size_t table=0;table<lineups.size();++table){
            std::vector<std::vector<Record>> counters(arms.size(),std::vector<Record>(size));
            std::atomic_int next=0;
            std::vector<std::thread> pool;
            std::atomic_bool failed=false;
            for(int j=0;j<jobs;++j)pool.emplace_back([&]{
                try{
                    while(!failed) {
                        int i=next++;
                        if(i>=size)break;
                        const int block=i/rotations,rot=(block+i%rotations)%9;
                        for(size_t k=0;k<arms.size();++k)
                            counters[k][i]=session(room,lineups[table],block,rot,arms[k]);
                    }
                }catch(const std::exception& e){std::cerr<<e.what()<<"\n";failed=true;}
            });
            for(auto& t:pool)t.join();
            if(failed)throw std::runtime_error("session failed");
            Json rows;
            for(size_t k=0;k<arms.size();++k){
                long long diff=0;
                for(auto& r:counters[k]){rows[arms[k]].push_back(r.row());diff+=r.chips;}
                std::cerr<<room<<" "<<labels[table]<<" "<<arms[k]<<" "<<diff*100./(6.*size*hands)<<" BB/100\n";
            }
            results.push_back({{"room",room},{"table",labels[table]},{"arms",rows}});
        }
        return results;
    }
};
}
int main(int argc,char** argv)try{
    if(argc!=2)throw std::runtime_error("usage: wpk2_arena config.json > output.json");
    const auto cfg=Json::parse(std::ifstream(argv[1]));
    int jobs=cfg.value("jobs",6); require(jobs>=1&&jobs<=12);
    Task t(cfg);
    Json out={{"settings",cfg},{"fields",{"chips","hands","vpip","pfr","topups","won","showdown",
             "table_fees","folds","deep","short"}},{"panels",t.run(jobs)}};
    for(const auto& [id,m]:t.nets)out["digests"][id]=std::to_string(m.digest);
    std::cout<<out.dump()<<'\n';
}catch(const std::exception& e){std::cerr<<e.what()<<'\n';return 1;}
