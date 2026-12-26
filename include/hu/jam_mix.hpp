#pragma once
#include <algorithm>
#include <cmath>
#include <span>
#include <stdexcept>
#include <utility>
#include <vector>

namespace hu::jam {
// For one possible attacker hand, values already sum over *compatible*
// defender hands. Weight accounts for attacker reach and joint normalization.
struct Line {
    double passive, base, full, weight;
    double value(double x) const {
        return std::max(passive, std::lerp(base, full, x));
    }
};
struct Score {
    double br = 0;
    // Upper bounds on the increase after adding arbitrary other fixed
    // options at this same information set, compared with each endpoint.
    double from_base = 0, from_full = 0;
};
inline Score evaluate(std::span<const Line> rows, double x) {
    Score out;
    for (const auto& row:rows) {
        const double b = row.value(x);
        out.br += row.weight*b;
        out.from_base += row.weight*std::max(0., b-row.value(0));
        out.from_full += row.weight*std::max(0., b-row.value(1));
    }
    return out;
}

// Minimize sum_j w_j max(passive_j, base_j + x (full_j-base_j)).
// The right derivative is monotone. Every interior crossing increases it
// by w_j |slope_j|. Use the rightmost minimizer, retaining full on ties.
inline double optimum(std::span<const Line> rows) {
    std::vector<std::pair<double,long double>> crossings;
    crossings.reserve(rows.size());
    long double slope=0;
    for (const auto& r:rows) {
        if (!(r.weight>=0) || !std::isfinite(r.weight) || !std::isfinite(r.passive)
                || !std::isfinite(r.base) || !std::isfinite(r.full))
            throw std::invalid_argument("invalid jam payoff");
        const double d=r.full-r.base;
        if (!d || !r.weight) continue;
        const long double change=static_cast<long double>(r.weight)*d;
        if (r.base>r.passive || (r.base==r.passive && d>0)) slope+=change;
        const double x=(r.passive-r.base)/d;
        if (x>0 && x<1) crossings.emplace_back(x,std::abs(change));
    }
    if (slope>0) return 0;
    std::sort(crossings.begin(),crossings.end());
    for (const auto& [x, change]:crossings) {
        slope+=change;
        if (slope>0) return x;
    }
    return 1;
}
} // namespace hu::jam
