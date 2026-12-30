#include "wpk9_drift/filter.hpp"
#include <iostream>
using namespace wpk2::drift;
int main(){
    Counter passive{},raise{};
    passive.record(false,true,true,false,false,false,false,true,0);
    raise.record(false,true,true,false,false,true,true,false,1);
    Filter f;
    f.commit(passive);
    require(f.age[0]==1&&f.adaptive.xy[0]==1);
    f.commit(raise);
    double change=hazard*(1.47/7),hold=(1.-hazard)*(1.47/8);
    require(std::abs(f.age[0]-change/(change+hold))<1.e-10);
    Filter steady;
    for(int i=0;i<150;++i)steady.commit(passive);
    auto changed=steady;
    for(int i=0;i<10;++i){steady.commit(passive);changed.commit(raise);}
    const auto probability=[](const Filter& s){return std::accumulate(s.age.begin(),s.age.begin()+12,0.);};
    require(probability(changed)>.95&&probability(steady)<.08);
    require(changed.adaptive.xy[1]/changed.adaptive.xy[0]>changed.stable.xy[1]/changed.stable.xy[0]);
    require(changed.hands==160&&std::abs(changed.fast.xy[0]-10)<1e-5);
    for(int j=0;j<500;++j){
        changed.commit(j%2?passive:raise);
        require(std::abs(std::accumulate(changed.age.begin(),changed.age.end(),0.)-1)<1e-10);
    }
    bool rejected=false;
    try{raise.xy[1]=0;f.commit(raise);}catch(...){rejected=true;}
    require(rejected);
    std::cout<<"PASS predictive weights, hand ordering and capped run-length filter\n";
}
