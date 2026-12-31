#include "../tools/wpk9_offline/value.hpp"
#include <cassert>
using namespace wpk2;
using namespace wpk2::offline;

int main(){
    const auto near=[](double a,double b){assert(std::abs(a-b)<1e-6);};
    const Probs ref{.75f,.25f},candidate{.25f,.75f};
    // A common per-network offset must cancel before computing the
    // disagreement on a call -> raise shift.
    table::Predictions y{};
    for(int j=0;j<3;++j){
        y[j][0]=j*5;
        y[j][1]=y[j][0]+2;
        y[j][6]=2;
        y[j][10]=.125f;
        y[j][11]=.375f;
    }
    auto v=tableValue(y,ref,candidate);
    near(v.edge,1);
    near(v.down,.125);
    near(v.spread,0);
    for(int j=0;j<3;++j){
        y[j][1]=y[j][0]+j*2;
        y[j][6]=j*2;
    }
    v=tableValue(y,ref,candidate);
    near(v.edge,1);
    near(v.spread,1);
    const auto reverse=tableValue(y,candidate,ref);
    near(reverse.edge,-1);
    near(reverse.spread,1);
    near(reverse.scale(120,60,2,.03),0);
    assert(v.scale(120,60,2,.03)<v.scale(120,6,2,.03));
    assert(v.scale(120,60,2,.03)<v.scale(120,60,1,.03));
    assert(v.scale(240,60,2,.03)<v.scale(120,60,2,.03));
    assert(v.scale(120,60,2,.03)<v.scale(120,60,2,0));
    assert(v.scale(120,60,2,.03)>0);

    look::Study study;
    study.mean={.1f,.3f};
    study.loss={.2f,.5f};
    study.error={.25f,0,0,0,0,.0625f};
    const Probs foldOnly{0,0,0,0,0,1};
    v=searchValue(study,foldOnly,candidate);
    near(v.edge,.25);
    near(v.down,.425);
    near(v.spread,.125);
    study.error={};
    near(searchValue(study,ref,candidate).spread,0);
}
