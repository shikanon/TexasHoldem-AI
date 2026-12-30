// Pre-registered direct paired simulation estimator for a single replacement
// at the first preflop decision. Later hero moves use the same continuation.
#include "wpk9_table/network.hpp"
#include <nlohmann/json.hpp>
#include <iostream>
namespace {
using namespace wpk2;
using namespace wpk2::table;
using Json=nlohmann::ordered_json;
void require(bool v){if(!v)throw std::logic_error("invalid table score");}
struct Score {
    double gain=0,down=0,change=0,raise=0,entered=0;
    void add(const Row& r,const Probs& p){
        for(int k=0;k<=fold;++k){
            double q=p[k]-r.base[k];
            change+=.5*std::abs(q);
            if(k==fold)continue;
            // Three of nine potential acting seats were sampled at random.
            double factor=q*r.info[7]/18.;
            gain+=factor*r.gain[k];
            down+=factor*r.down[k];
            entered+=q;raise+=q*(k>0);
        }
    }
};
struct Game {
    int mode=-1;
    int rows=0,visible=0;
    std::vector<Score> scores;
};
void run(const Json& input){
    Ensemble nets(input.at("weights"));
    std::vector<Pricing> params;
    for(auto& row:input.at("policies")){
        auto& p=params.emplace_back(Pricing{row.at(0),row.at(1),row.at(2),row.at(3)});
        p.check();
    }
    int ref=input.at("ref_rows");
    std::ifstream test(input.at("reference").get<std::string>(),std::ios::binary);
    bool ablation=input.at("ablation");
    std::vector<Game> games(input.at("sessions").get<int>());
    int n=0;
    std::ifstream f(input.at("data").get<std::string>(),std::ios::binary);
    require(f.good()&&test.good()&&!params.empty());
    float error=0;
    Row r;
    while(f.read(reinterpret_cast<char*>(&r),sizeof(r))){
        auto& g=games.at(int(r.info[0]));
        int mode=int(r.info[9]);
        require(mode>=0&&mode<8&&r.input.state[111]==0);
        if(g.mode<0){g.mode=mode;g.scores.resize(params.size());}
        require(g.mode==mode);
        g.rows++;
        if(r.info[8]==0&&r.info[1]>0)g.visible++;
        auto predicted=nets.eval(r.input);
        if(n<ref){
            Predictions expected;
            require(bool(test.read(reinterpret_cast<char*>(&expected),sizeof(expected))));
            for(int j=0;j<3;++j)for(int k=0;k<32;++k){
                auto e=std::abs(expected[j][k]-predicted[j][k]);
                if(!(e<.00025f)){
                    std::cerr<<"parity "<<n<<" group "<<j<<" output "<<k<<" C++ "<<predicted[j][k]
                             <<" MLX "<<expected[j][k]<<" error "<<e<<"\n";
                    require(false);
                }
                error=std::max(error,e);
            }
        }
        std::array<bool,6> legal{};
        for(int k=0;k<5;++k)legal[k]=r.mask[k];
        legal[5]=r.input.state[39];
        Estimate estimate(predicted);
        for(size_t i=0;i<params.size();++i)g.scores[i].add(r,estimate.mix(r.base,legal,params[i]));
        if(ablation){
            for(auto& seat:r.input.seats)std::fill_n(seat.begin(),14,0.f);
            if(g.scores.size()==params.size())g.scores.emplace_back();
            Estimate blind(nets.eval(r.input));
            g.scores.back().add(r,blind.mix(r.base,legal,params[0]));
        }
        ++n;
    }
    require(f.eof()&&f.gcount()==0&&n>=ref);
    Json rows=Json::array();
    for(const auto& g:games){
        require(g.rows>0);
        auto stats=Json::array();
        for(const auto& k:g.scores)stats.push_back({k.gain,k.down,k.change,k.raise,k.entered});
        rows.push_back({g.mode,g.rows,g.visible,stats});
    }
    std::cout<<Json{{"rows",n},{"error",error},{"games",rows}}.dump()<<'\n';
}
}
int main()try{Json q;std::cin>>q;run(q);}
catch(const std::exception& e){std::cerr<<e.what()<<'\n';return 1;}
