// Offline order prior for a full-ring search. One common board and nested
// random fields per trial, one canonical suit representative for each class.
#include "hu/game.hpp"
#include <algorithm>
#include <cmath>
#include <iostream>
#include <random>

int main() {
    constexpr unsigned trials=8192;
    std::mt19937 rng(20261227);
    // Avoid depending on the library's uniform_int_distribution mapping.
    const auto pick = [&](unsigned n) {
        unsigned r;
        do { r=rng(); } while (r<(-n)%n);
        return r%n;
    };
    std::cout << "// Generated with tools/wepoker9_equities.cpp. Showdown share in ppm, 8192 trials/class.\n"
              << "#pragma once\nnamespace multi {\ninline constexpr int equity_ppm[169][8] = {\n";
    for (int i=0;i<169;++i) {
        int a=i/13, b=i%13;
        const hu::Hand own{a,b+(a<=b?13:0)};
        std::array<int,50> deck{};
        int n=0;
        for (int j=0;j<52;++j) if (j!=own[0] && j!=own[1]) deck[n++]=j;
        if (n!=50) return 1;
        double wins[8]{};
        hu::Board board(5);
        for (unsigned t=0;t<trials;++t) {
            for (int k=0;k<21;++k) std::swap(deck[k],deck[k+pick(50-k)]);
            std::copy_n(deck.begin(),5,board.begin());
            int rank=hu::rank7(own,board), tied=1;
            for (int j=0;j<8;++j) {
                const int other=hu::rank7({deck[5+2*j],deck[6+2*j]},board);
                if (other>rank) break;
                if (other==rank) ++tied;
                wins[j]+=1.0/tied;
            }
        }
        std::cout << "    {";
        for (int k=0;k<8;++k)
            std::cout << (k?",":"") << std::lround(1000000*wins[k]/trials);
        std::cout << "},\n";
    }
    std::cout << "};\n} // namespace multi\n";
}
