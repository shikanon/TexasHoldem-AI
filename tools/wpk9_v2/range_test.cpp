// Synthetic, held-out range calibration. The inference function takes only a
// public trace and the acting seat's blockers. The evaluator consults the true
// cards only after it receives each normalized range.
#include "wpk9_v2/belief.hpp"
#include "wpk9_v2/simulation.hpp"
#include <nlohmann/json.hpp>
#include <iostream>
#include <map>

namespace {
using namespace wpk2;
using namespace wpk2::look;
using namespace wpk2::sim;
using Json=nlohmann::ordered_json;
struct Metric {
    int n=0;
    double bits=0,ss=0,top=0,mass=0,pct=0;
    void measure(const Range& range,uint64_t truth,double power) {
        const auto& v=range.combos;
        auto it=std::find_if(v.begin(),v.end(),[&](auto& x){return x.bits==truth;});
        if(it==v.end())throw std::logic_error("missing legal hole cards");
        double total=0,higher=0,equal=0;
        int stronger=0,ties=0;
        for(auto& c:v){
            auto w=std::pow(c.weight,power);
            total+=w;
            if(c.weight>it->weight){higher+=w; ++stronger;}
            if(c.weight==it->weight){equal+=w; ++ties;}
        }
        double gain=std::log2(std::max(1e-50,std::pow(it->weight,power)*v.size()/total));
        // Divide tied ranks fractionally at each threshold.
        double q=(.1*v.size()-stronger)/ties;
        top+=std::clamp(q,0.,1.);
        mass+=std::clamp((.50*total-higher)/equal,0.,1.);
        pct+=(stronger+.5*ties)/v.size();
        ++n;bits+=gain;ss+=gain*gain;
    }
    Json json()const{
        if(n<2)throw std::logic_error("not enough range samples");
        return {{"n",n},{"bits",bits/n},{"se",std::sqrt(std::max(0.,ss-bits*bits/n)/n/(n-1))},
                {"top10",top/n},{"coverage50",mass/n},{"rank",pct/n}};
    }
};
struct Entry{
    Bundle model;
    std::array<std::array<Metric,4>,5> metrics{};
    explicit Entry(const std::string& file):model(file){}
};
constexpr std::array<double,5> exponents{.55,.75,.90,1.,1.2};
}
int main(int argc,char** argv)try{
    if(argc!=2)throw std::runtime_error("expected an audit config");
    auto spec=Json::parse(std::ifstream(argv[1]));
    const int count=spec.at("per_street"),seed=spec.at("seed");
    if(count<10||count>50000||seed<=0)throw std::runtime_error("bad settings");
    std::map<std::string,Entry> models;
    for(auto& [id,file]:spec.at("models").items())models.try_emplace(id,file.get<std::string>());
    if(models.empty())throw std::runtime_error("no models");
    std::vector<Model> roster;
    for(auto& file:spec.at("population"))roster.emplace_back(file.get<std::string>());
    std::array<int,4> used{};
    int hands=0;
    while(*std::min_element(used.begin(),used.end())<count){
        if(++hands>200*count)throw std::runtime_error("insufficient observations");
        Stream rng{mix((uint64_t(seed)<<32)|unsigned(hands))};
        int room=rng.index(6),target=rng.index(4);
        if(used[target]==count)continue;
        Start start{{},Seats(511),rng.index(9),3,6,room>=3?6:3};
        Roster table;
        auto share=.12+.63*rng.unit();
        for(int i=0;i<9;++i){
            start.stack[i]=rng.index(2)?600:36+rng.index(1200);
            auto& a=table[i];
            a=random_player(rng,roster,share);
            if(a.style==3){
                a.model=&roster[rng.index(int(roster.size()))];
                a.temp=a.model->tuning.temperature*(.85+rng.unit());
            }
        }
        Trace t;
        History hist;
        Betting s(start);
        Deal d(rng.next());
        while(!s.done()&&s.street<=target){
            const int hero=s.actor;
            // Select a seat based only on public evidence. No showdown,
            // stack commitment outcome or target hand filter.
            int need=-1;
            if(s.street==target) {
                for(auto it=hist.rbegin();it!=hist.rend();++it){
                    const int a=it->state.actor;
                    if(a!=hero&&s.live[a]&&it->move.kind!=Kind::Check){need=a;break;}
                }
            }
            if(need>=0){
                const auto board=public_prefixes(d.board[target]);
                Deck deck(d.hole[hero],d.board[target]);
                for(auto& [name,entry]:models){
                    Range posterior;
                    if(!posterior.infer(need,entry.model,deck,hist,board,room,{Clock::time_point::max()}))
                        throw std::runtime_error("inference failed");
                    for(int i=0;i<int(exponents.size());++i)
                        entry.metrics[i][target].measure(posterior,mask(d.hole[need]),exponents[i]/entry.model.opt.tempering);
                }
                ++used[target];break;
            }
            auto move=decide(d,s,t,table,room);
            hist.push_back({s,t.path,move});
            t.act(s,move);
        }
    }
    Json data={{"config",spec},{"indices",hands}};
    for(auto& [name,entry]:models){
        data["digests"][name]=std::to_string(entry.model.digest);
        for(size_t k=0;k<exponents.size();++k){
            Json streets=Json::array();
            for(auto& m:entry.metrics[k])streets.push_back(m.json());
            data["models"][name].push_back({{"temperature_power",exponents[k]},{"streets",streets}});
        }
    }
    std::cout<<data.dump(2)<<"\n";
}catch(const std::exception& e){std::cerr<<e.what()<<"\n";return 1;}
