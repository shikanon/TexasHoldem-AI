#include "hu/river.hpp"

#include <onnxruntime_cxx_api.h>

#include <algorithm>
#include <map>
#include <span>

namespace hu {
namespace {

// Observation contract: protortyp/river@0d437f1, train/slumbot_eval.py.
// The model sees amounts as increments *after* the call. The game engine
// accepts a street total. Round exact half chips to even as in torch.round.
std::array<int, 7> targets(const State& s) {
    const auto fraction = [&](int quarters) {
        const int numerator = s.pot() * quarters;
        const int whole = numerator / 4;
        const int round_up = numerator % 4 > 2 || (numerator % 4 == 2 && whole % 2);
        return std::clamp(s.bet[1 - s.actor] + whole + round_up, s.min_to(), s.max_to());
    };
    return {s.min_to(), fraction(2), fraction(3), fraction(4),
            fraction(6), fraction(10), s.max_to()};
}

struct Observation {
    std::array<float, 17> scalars{};
    std::array<bool, 4> mask{};
    std::array<float, 129> history{};
    std::array<int, 7> raises{};
};

Observation encode(const State& s) {
    if (s.terminal || s.street < 0 || s.street > 3 ||
        s.board.size() != static_cast<std::size_t>(s.board_size()))
        throw std::invalid_argument("River requires a live decision and complete visible board");
    if (s.initial < 10000 || s.initial > 20000)
        throw std::invalid_argument("River requires 100-200 BB starting stacks");

    Observation obs;
    State replay = State::start(s.button, s.initial);
    int raises = 0, aggressor = -1, actions = 0;
    for (std::size_t i = 0; i < s.history.size(); ++i) {
        const Event& e = s.history[i];
        if (e.seat != replay.actor || e.street != replay.street || e.street > s.street)
            throw std::invalid_argument("River history seat or street mismatch");
        if (replay.board.size() != static_cast<std::size_t>(replay.board_size()))
            replay.reveal(Board(s.board.begin(), s.board.begin() + replay.board_size()));
        if (!replay.legal(e.action))
            throw std::invalid_argument("River history contains illegal action");

        int bucket = 0;
        if (e.action.kind == Kind::Raise) {
            const auto amounts = targets(replay);
            // The token is approximate, the state retains the exact chip amount.
            for (int j = 1; j < 7; ++j)
                if (std::abs(amounts[j] - e.action.to) < std::abs(amounts[bucket] - e.action.to))
                    bucket = j;
            if (e.street == s.street &&
                e.action.to - replay.bet[1 - e.seat] >= replay.last_raise) {
                ++raises;
                aggressor = e.seat;
            }
        }
        if (e.street == s.street) ++actions;
        if (i < 32) {
            // Canonical seats BTN=0, BB=1, independent of physical seat IDs.
            obs.history[4*i] = e.seat == s.button ? 1.f : 2.f;
            obs.history[4*i+1] = static_cast<float>(static_cast<int>(e.action.kind) + 1);
            obs.history[4*i+2] = static_cast<float>(bucket + 1);
            obs.history[4*i+3] = static_cast<float>(e.street + 1);
        }
        replay.act(e.action);
    }
    // Validate even when no action has been taken on the current street.
    replay.reveal(s.board);
    if (replay != s)
        throw std::invalid_argument("River state disagrees with public history");

    obs.history[128] = static_cast<float>(std::min<std::size_t>(32, s.history.size()));
    const int p = s.actor, q = 1 - p;
    const float pot = static_cast<float>(s.pot()), initial = static_cast<float>(s.initial);
    const auto* last = actions ? &s.history.back() : nullptr;
    // A new street resets the network's last raise to zero. The game keeps
    // the blind as a lower bound even when nobody has opened betting yet.
    obs.scalars = {
        p == s.button ? 0.f : 1.f,
        s.stack[p] / initial, s.stack[q] / initial,
        s.bet[p] / pot, s.bet[q] / pot, pot / (2 * initial),
        static_cast<float>(s.call()) / s.stack[p], s.street / 5.f,
        (s.street == 0 || raises ? s.last_raise : 0) / initial,
        raises / 4.f, aggressor == p ? 1.f : aggressor == q ? 0.5f : 0.f,
        std::min(actions, 15) / 15.f,
        last ? (1 + static_cast<int>(last->action.kind)) / 4.f : 0.f,
        last && last->action.kind == Kind::Raise ? 1.f : 0.f,
        last ? last->paid / initial : 0.f,
        100.f / initial, std::min(s.stack[p], s.stack[q]) / 20000.f
    };
    // Use our legal set, in particular no free fold when checking is legal.
    obs.mask = {s.legal({Kind::Fold}), s.legal({Kind::Check}),
                s.legal({Kind::Call}), s.legal({Kind::Raise, s.max_to()})};
    obs.raises = targets(s);
    return obs;
}

template<std::size_t N>
std::array<double, N> softmax(const float* logits, const bool* legal = nullptr) {
    double peak = -INFINITY;
    std::array<double, N> result{};
    for (std::size_t i = 0; i < N; ++i) {
        if (legal && !legal[i]) continue;
        if (!std::isfinite(logits[i])) throw std::runtime_error("nonfinite River logit");
        peak = std::max(peak, static_cast<double>(logits[i]));
    }
    double total = 0;
    for (std::size_t i = 0; i < N; ++i) {
        if (legal && !legal[i]) continue;
        result[i] = std::exp(logits[i] - peak);
        total += result[i];
    }
    if (!(total > 0)) throw std::runtime_error("empty River distribution");
    for (auto& x : result) x /= total;
    return result;
}

Dist decode(const Observation& obs, const float* actions, const float* raises) {
    const auto p = softmax<4>(actions, obs.mask.data());
    Dist dist;
    dist.reserve(9);
    for (int k = 0; k < 3; ++k)
        if (obs.mask[k]) add(dist, {static_cast<Kind>(k)}, p[k]);
    if (obs.mask[3]) {
        const auto sizes = softmax<7>(raises);
        for (int k = 0; k < 7; ++k)
            add(dist, {Kind::Raise, obs.raises[k]}, p[3] * sizes[k]);
    }
    return dist;
}

// Mirror the graph's first-occurrence suit mapping *only* for deduplication.
// Always send a raw representative. Feeding already-canonical cards through
// the graph a second time can reverse the tie-break of pocket pairs.
using Cards = std::array<int64_t, 7>;

Cards raw_cards(Hand hand, const Board& board) {
    Cards c{hand[0], hand[1], -1, -1, -1, -1, -1};
    std::copy(board.begin(), board.end(), c.begin() + 2);
    return c;
}

Cards canonical_key(Cards c) {
    if (c[1] % 13 > c[0] % 13 || (c[1] % 13 == c[0] % 13 && c[1] > c[0]))
        std::swap(c[0], c[1]);
    int suits[] = {-1, -1, -1, -1};
    int next = 0;
    for (auto& id : c) {
        if (id < 0) continue;
        int& suit = suits[id / 13];
        if (suit < 0) suit = next++;
        id = suit * 13 + id % 13;
    }
    return c;
}

} // namespace

struct River::Impl {
    Ort::Env env{ORT_LOGGING_LEVEL_WARNING, "river"};
    Ort::Session session{nullptr};

    Impl(const std::string& path, int threads) {
        if (threads < 1) throw std::invalid_argument("invalid ORT thread count");
        Ort::SessionOptions opts;
        opts.SetIntraOpNumThreads(threads);
        opts.SetInterOpNumThreads(1);
        opts.SetExecutionMode(ORT_SEQUENTIAL);
        session = Ort::Session(env, path.c_str(), opts);
    }

    void run(const Observation& obs, std::span<const Cards> rows, std::span<Dist> dst) {
        const auto n = static_cast<int64_t>(rows.size());
        Ort::AllocatorWithDefaultOptions alloc;
        const int64_t card_shape[] = {n, 7}, scalar_shape[] = {n, 17};
        const int64_t mask_shape[] = {n, 4}, state_shape[] = {1, n, 129};
        Ort::Value inputs[] = {
            Ort::Value::CreateTensor<int64_t>(alloc, card_shape, 2),
            Ort::Value::CreateTensor<float>(alloc, scalar_shape, 2),
            Ort::Value::CreateTensor<bool>(alloc, mask_shape, 2),
            Ort::Value::CreateTensor<float>(alloc, state_shape, 3),
            Ort::Value::CreateTensor<float>(alloc, state_shape, 3)
        };
        auto* cards = inputs[0].GetTensorMutableData<int64_t>();
        auto* scalars = inputs[1].GetTensorMutableData<float>();
        auto* masks = inputs[2].GetTensorMutableData<bool>();
        auto* history = inputs[3].GetTensorMutableData<float>();
        std::fill_n(inputs[4].GetTensorMutableData<float>(), n * 129, 0.f);
        for (std::size_t i = 0; i < rows.size(); ++i) {
            std::copy_n(rows[i].data(), 7, cards + 7*i);
            std::copy_n(obs.scalars.data(), 17, scalars + 17*i);
            std::copy_n(obs.mask.data(), 4, masks + 4*i);
            std::copy_n(obs.history.data(), 129, history + 129*i);
        }
        constexpr const char* names[] = {"cards", "scalars", "action_mask", "h", "c"};
        constexpr const char* heads[] = {"action_logits", "raise_logits"};
        auto outputs = session.Run(Ort::RunOptions{nullptr}, names, inputs, 5, heads, 2);
        for (int k = 0; k < 2; ++k) {
            const auto info = outputs[k].GetTensorTypeAndShapeInfo();
            if (info.GetElementType() != ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT ||
                info.GetShape() != std::vector<int64_t>{n, k == 0 ? 4 : 7})
                throw std::runtime_error("incompatible River model output");
        }
        const auto* actions = outputs[0].GetTensorData<float>();
        const auto* raises = outputs[1].GetTensorData<float>();
        for (std::size_t i = 0; i < rows.size(); ++i)
            dst[i] = decode(obs, actions + 4*i, raises + 7*i);
    }
};

River::River(const std::string& path, int threads) : impl(std::make_unique<Impl>(path, threads)) {}
River::~River() = default;

Dist River::predict(const State& s, Hand h) {
    const auto obs = encode(s);
    if (h[0] < 0 || h[0] >= 52 || h[1] < 0 || h[1] >= 52 ||
        h[0] == h[1] || blocked(h, s.board))
        throw std::invalid_argument("invalid River hole cards");
    const auto row = raw_cards(h, s.board);
    Dist result;
    impl->run(obs, {&row, 1}, {&result, 1});
    return result;
}

PolicyTable River::predict_all(const State& s, std::size_t batch_size,
                               const std::function<bool()>& cancel) {
    if (batch_size == 0 || batch_size > 1326) throw std::invalid_argument("bad River batch size");
    const auto obs = encode(s);
    std::map<Cards, std::size_t> unique;
    std::vector<Cards> rows;
    std::array<int, 1326> index{};
    for (int i = 0; i < 1326; ++i) {
        const auto h = hand_of(i);
        if (blocked(h, s.board)) {
            index[i] = -1;
            continue;
        }
        const auto cards = raw_cards(h, s.board);
        const auto [it, inserted] = unique.emplace(canonical_key(cards), rows.size());
        if (inserted) rows.push_back(cards);
        index[i] = static_cast<int>(it->second);
    }

    std::vector<Dist> evaluated(rows.size());
    for (std::size_t offset = 0; offset < rows.size(); offset += batch_size) {
        if (cancel && cancel()) return {};
        const auto count = std::min(batch_size, rows.size() - offset);
        impl->run(obs, std::span(rows).subspan(offset, count),
                  std::span(evaluated).subspan(offset, count));
    }
    PolicyTable result(1326);
    for (int i = 0; i < 1326; ++i)
        if (index[i] >= 0) result[i] = evaluated[index[i]];
    return result;
}

} // namespace hu
