// Score only observations after the first ten hands. A column after the
// 48 history inputs can never be read by Gate::operator().
#include "wpk9_recall/retention.hpp"
#include <nlohmann/json.hpp>
#include <iomanip>
#include <iostream>
#include <numeric>

namespace {
using namespace wpk2::recall;
using Json=nlohmann::ordered_json;
using Row=std::array<float,64>;
struct Summary {
    int n=0;
    std::array<double,6> clocks{};
    double original=0,separate=0,medium=0,learned=0,oldPre=0,learnedPre=0,mediumPre=0;
    void add(const Row& r,const Weights& w){
        ++n;
        original-=r[58];
        separate-=r[56]+double(r[57]);
        medium-=r[54]+double(r[55]);
        oldPre-=r[56];
        mediumPre-=r[54];
        for(int h=0;h<2;++h){
            double mass=0;
            for(int j=0;j<3;++j){
                mass+=w[h][j]*std::exp(double(r[48+h*3+j]));
                clocks[h*3+j]+=w[h][j];
            }
            require(mass>0&&mass<=1.000001);
            learned-=std::log(mass);
            if(!h)learnedPre-=std::log(mass);
        }
    }
    Json result()const{
        require(n>0);
        return {{"rows",n},{"original",original},{"separate",separate},{"medium",medium},
            {"learned",learned},{"originalPre",oldPre},{"learnedPre",learnedPre},
            {"mediumPre",mediumPre},{"weights",clocks}};
    }
};
Json score(const Gate& net,const char* input,const char* expected){
    std::ifstream raw(input,std::ios::binary),other;
    if(expected)other.open(expected,std::ios::binary);
    std::array<Summary,11> group{};
    int rows=0;
    double maxError=0;
    Row r{};
    while(raw.read(reinterpret_cast<char*>(r.data()),sizeof(r))){
        for(auto v:r)require(std::isfinite(v));
        Features x;
        std::copy_n(r.begin(),x.size(),x.begin());
        const auto w=net(x);
        if(expected){
            for(auto& clock:w)for(double a:clock){
                float ref;
                require(bool(other.read(reinterpret_cast<char*>(&ref),sizeof(ref)))&&std::isfinite(ref));
                maxError=std::max(maxError,std::abs(a-ref));
            }
        }
        const int h=r[59],kind=r[60],since=r[61];
        require(0<=kind&&kind<5&&h>=10&&h<=1600);
        ++rows;
        group[0].add(r,w);
        if(kind==0&&h>=100)group[1].add(r,w);
        if(kind>0&&since>=0&&since<20)group[2].add(r,w);
        group[3+kind].add(r,w);
        group[h<25?8:h<100?9:10].add(r,w);
    }
    require(raw.eof()&&!raw.gcount()&&rows>0&&(!expected||other.peek()==EOF));
    const char* names[]={"combined","lateStable","changes20","steady","switch","abrupt","gradual",
                        "return","early","mid","late"};
    Json out;
    out["n"]=rows;
    out["error"]=maxError;
    for(int k=0;k<11;++k)out["groups"][names[k]]=group[k].result();
    return out;
}
}
int main(int argc,char** argv)try{
    require(argc==4||argc==5);
    Gate net(argv[1]);
    if(argc==5){
        require(std::string(argv[2])=="parity");
        auto r=score(net,argv[3],argv[4]);
        require(r["error"].get<double>()<1.e-5);
        std::cout<<r.dump()<<std::endl;
    }else{
        int chunks=std::stoi(argv[3]);
        require(chunks>0&&chunks<=64);
        for(int i=0;i<chunks;++i){
            std::string path=std::string(argv[2])+"/part-"+std::to_string(i)+".bin";
            std::cout<<score(net,path.c_str(),nullptr).dump()<<std::endl;
        }
    }
    return 0;
}catch(const std::exception& e){std::cerr<<e.what()<<"\n";return 1;}
