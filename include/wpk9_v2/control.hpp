#pragma once
#include "wpk9_v2/network.hpp"
#include "wpk9_v2/range_table.hpp"

namespace wpk2 {
inline float prior_equity(int id,float width,float extra) {
    auto level=[&](int k) {
        const auto& e=range_equity[id][k];
        return (e[0]+clip(extra)*(e[1]-e[0]))*.0001f;
    };
    float q=width*1000;
    int j=1;
    while(j<15&&range_width[j]<q)++j;
    return std::lerp(level(j-1),level(j),
         clip((q-range_width[j-1])/(range_width[j]-range_width[j-1])));
}

// Regularize large deviations on rare preflop branches against a second
// estimate of hand value. This is a soft prior, not a solved betting game.
inline void calibrate(const Control& c,const Betting& s,const Path& path,const Cards& v,
                      const Menu& m,int panel,const Scores& y,Probs& z) {
    if(s.street) {
        for(int k=0;k<actions;++k)if(m.ok[k]){
            float amount=k?float(m.move[k].to-m.price)/m.pot:0;
            float predicted=k?.45f*y[k]+.55f*(y[0]+y[5+k]):y[0];
            z[k]=predicted-c.post_risk*std::max(0.f,y[10+k])+
                 (m.call?c.defend:0)+(k?c.post-c.post_size*amount:0);
        }
        return;
    }
    const auto& t=path.st[0];
    const float q=.46f*v.x[6]+.54f*v.x[7];
    const int pos=position(s.actor,s.button());
    const float price=float(m.call)/m.pot;
    const bool high=panel>=3;
    const int n=int(s.live.count());
    const float chips=m.pot/m.scale;
    const float playable=.016f*v.x[3]+.022f*v.x[2]+.013f*v.x[4];
    const float depth=clip(float(std::min(m.behind,m.largest))/m.pot,0,8);
    const bool fixed=panel%3==2;
    const float reg=c.confidence;
    // An additional unit of regularization prices pressure still to act
    // and reduces exposure when an empirical rollout expects people to
    // fold too often against a small re-raise.
    const float robust=clip(reg-1);
    if(!t.raises){
        const float open[]={.20,.23,.26,.30,.35,.43,.60,.67,.57};
        float edge=q+open[pos]-1+.10f*high+.04f*(t.flats>0)+.04f*(n<=3);
        float check=(.34f*edge+playable-.04f)*chips;
        if(!m.call)check=(.33f*q)*chips;
        for(int k=0;k<actions;++k)if(m.ok[k]){
            float frac=k?float(m.move[k].to-m.price)/m.pot:0;
            float lead=(.49f*edge+playable-.02f+.11f*frac*(q-.88f))*chips;
            if(!m.call)lead+=.23f*chips;
            float base=k?lead:check;
            if(fixed&&m.pot<100&&m.pot+2.f*frac*m.pot>=100)base-=.08f;
            // Bounded disagreement for weaker hands. Premium upside is
            // unbounded by this regularizer when opening into a full table.
            float upper=.11f+.95f*std::max(0.f,q-.72f);
            float estimate=reg>0 && q<.975f?std::min(z[k],upper/std::max(.2f,reg)):z[k];
            z[k]=std::lerp(estimate,base,c.opening)+c.enter+(k?c.raise-c.large*frac:0);
            if(robust>0&&m.call){
                float tilt=clip((q-.87f)*8);
                z[k]+=robust*((k?.024f:-.042f)*tilt-.035f*clip(-edge*3));
            }
        }
        return;
    }

    const int raiser=position(t.last,s.button());
    bool late=raiser>=5;
    float w=t.raises==1?.17f+.014f*raiser+.095f*late:
            t.raises==2?.073f+.031f*late:t.raises==3?.042f:.022f;
    if(t.to>=300)w=std::min(w,.052f);
    if(t.to>=510)w=std::min(w,.037f);
    if(t.fraction>1.2f)w*=.8f;
    if(t.to<=90&&high)w*=1.27f;
    w=clip(w*c.width,.008f,.95f);
    float extra=t.flats+std::max(0,m.allin-1);
    if(!m.closing&&n>=3)extra+=.073f*std::max(0,n-2-t.flats);
    const float call_eq=prior_equity(v.id,w,extra);
    float when_called=prior_equity(v.id,w*(t.raises>=2?.64f:.46f),extra*.74f);
    const float fee=float(fee_chips(m.pot,6,true,rules(panel)))/m.pot;
    float net=1-fee;
    if(m.closing)net=float(m.top_return+m.call)/m.pot;
    float realize=1.f;
    if(!m.closing)realize-=clip(depth*.055f,0,.20f)+(pos>=7?.08f:.014f)+.025f*std::max(0,n-3);
    const float call_value=(call_eq*net*realize-price)*chips;
    bool extreme=t.to>=150||t.raises>=3||m.closing;
    const float alpha=extreme?1-(1-c.facing)*.28f:c.facing;
    const float control=clip(float(t.to)/240,.0f,1);
    for(int k=0;k<actions;++k)if(m.ok[k]){
        float frac=k?float(m.move[k].to-m.price)/m.pot:0;
        const float counter_cost=clip(.013f*(n-2)+.021f*std::max(t.raises-1,0),0,.12f);
        float estimate=call_value;
        if(k){
            float earn=when_called*net-price+frac*(2*when_called-1);
            float folds=m.allin?0.f:clip(.27f+.12f*frac-.065f*t.flats-.051f*t.raises-.036f*(n-2),0,.36f);
            // Fold-out has no value if the preexisting matched pot is
            // swallowed by the flat fee. More precise terminal logic below.
            estimate=((1-folds)*earn+folds*(net-price)-counter_cost)*chips;
            if(fixed&&m.pot<100&&m.pot+2.f*frac*m.pot>=100)estimate-=.09f;
        }
        float gap=clip(.16f-.065f*control,.05f,.20f);
        float residual=z[k]-estimate;
        residual=std::lerp(residual,clip(residual,-gap,gap),clip(reg));
        z[k]=estimate+(1-alpha)*residual+c.enter*(1-control)+(k?c.raise-c.large*frac:0);
        if(robust>0&&!m.closing){
            const float pressure=clip(.96f-q);
            const float steal=clip((.97f-q)*3);
            const float risk=clip((float(m.call)+6.f)/m.pot*3);
            const float overcall=clip((t.flats+.1f)*.45f);
            float debit=risk*(.19f*pressure+.027f*steal+.041f*overcall);
            if(k)debit+=(.11f+.06f*frac)*steal+.28f*pressure;
            z[k]-=robust*debit*chips;
        }
    }
}
inline Probs score_model(const Model& model,const Betting& s,const Path& path,const Cards& view,
                         const Menu& menu,int panel,const Scores& raw) {
    auto scores=utility(raw,menu,model.tuning);
    if(model.calibrated)calibrate(model.control,s,path,view,menu,panel,raw,scores);
    return scores;
}
} // namespace wpk2
