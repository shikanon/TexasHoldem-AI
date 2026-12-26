#pragma once

#include "hu/policy.hpp"

#include <cstddef>
#include <memory>
#include <functional>

namespace hu {

// River v3 (rnad_v3_45b.onnx). Only the acting seat's visible cards and
// replayable public state enter the policy. No state is carried between calls.
class River {
    struct Impl;
    std::unique_ptr<Impl> impl;
public:
    explicit River(const std::string& path, int threads = 2);
    ~River();

    Dist predict(const State&, Hand);
    // 1,326 combo slots. Entries blocked by the board stay empty.
    // A cancellation between batches returns an empty vector. Partial
    // tables may never be used as ranges or inserted into a cache.
    PolicyTable predict_all(const State&, std::size_t batch_size = 64,
                            const std::function<bool()>& cancel = {});
};

} // namespace hu
