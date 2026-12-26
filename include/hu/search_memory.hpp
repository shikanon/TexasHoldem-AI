#pragma once

#include <algorithm>
#include <cstddef>

namespace hu::memory {
// kern.memorystatus_vm_pressure_level exports Dispatch flags, not the
// private XNU enumeration. A failed read is represented by -1.
enum class Level { normal, warning, critical, unknown };
constexpr Level level(int flags) {
    if (flags < 0) return Level::unknown;
    if (flags & 4) return Level::critical;
    if (flags & 2) return Level::warning;
    return flags == 1 ? Level::normal : Level::unknown;
}
constexpr const char* name(Level p) {
    switch (p) {
        case Level::normal: return "normal";
        case Level::warning: return "warning";
        case Level::critical: return "critical";
        default: return "unknown";
    }
}

struct Limits {
    int lanes;
    std::size_t batch, preflop, postflop;
    long stop_mib;
};
constexpr Limits limits(Level p, int threads) {
    // At most one inference pool shared by the callers in the search worker.
    const int max_calls = std::clamp(threads,1,2)*3;
    if (p == Level::normal) return {max_calls, 16, 32, 48, 5500};
    if (p == Level::critical) return {0, 0, 0, 0, 0};
    return {std::min(max_calls,5), 16, 16, 8, 512};
}

struct Guard {
    double resume_at = 0;
    const char* check(Level p, long mib, double now) {
        if (p == Level::critical || mib >= limits(p,1).stop_mib) {
            resume_at = now + 30000;
            return p == Level::critical ? "critical" : "footprint_cap";
        }
        // Do not admit unmetered work or refresh the cooldown for a read failure.
        if (mib < 0) return "footprint_unknown";
        return now < resume_at ? "cooldown" : nullptr;
    }
};
} // namespace hu::memory
