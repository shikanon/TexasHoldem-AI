// Differential test driver. Python sends only public state and legal policy
// probabilities. No model, private cards, or CFR bundle are loaded.
#include "hu/cfr.hpp"
#include <iostream>

using namespace hu;
int main() try {
    for (std::string line;std::getline(std::cin,line);) {
        const auto row=Json::parse(line);
        const auto state=decode(row);
        const auto projection=project_cfr_menu(state,distribution(row.at("policy"),state));
        std::cout<<Json{{"menu",encode(projection.policy)},{"moved",projection.moved},
                        {"clipped",projection.clipped}}.dump()<<'\n';
    }
    return 0;
} catch (const std::exception& e) {
    std::cerr<<e.what()<<'\n';
    return 1;
}
