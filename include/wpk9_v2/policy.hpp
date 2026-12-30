#pragma once
#include "wpk9_v2/control.hpp"

namespace wpk2 {
struct Advice {
    Menu menu;
    Cards view;
    Scores raw;
    Probs scores,prob;
    const char* guard="none";
    Advice(const Model& model,const Betting& s,const Path& path,Hand h,const Board& board,int panel):
        menu(s,path,panel),view(h,board),raw(model.eval(features(s,path,view,menu,panel))),
        scores(score_model(model,s,path,view,menu,panel,raw)) {
        if(menu.dominated)guard="negative_even_if_best";
        if(s.street==3&&menu.closing&&menu.ok[0]&&view.made.lose==0){
            // Worst case for a locked river hand: every other live player
            // splits. The room, uncalled return, odd chips and side pots
            // still apply. Leave fold available at a net-negative fee cliff.
            Betting end=s;
            end.act(s.actor,menu.move[0]);
            Chips weak{};
            if(!view.made.tie)weak[s.actor]=1;
            const int floor=settle(end,s.button(),6,rules(panel),weak).net[s.actor]+s.paid[s.actor];
            if(floor>0){
                scores[0]=std::max(scores[0],floor/menu.scale);
                menu.ok[fold]=false;
                guard="locked_call";
            }
        }
        prob=distribution(menu,scores,model.calibrated&&s.street?model.control.post_temp:model.tuning.temperature);
    }
};
} // namespace wpk2
