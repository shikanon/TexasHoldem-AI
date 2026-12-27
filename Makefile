CXX := clang++
CXXFLAGS := -std=c++20 -O3 -Wall -Wextra -Wpedantic -MMD -MP
CPPFLAGS := -Iinclude -isystem .local/include -isystem .local/onnx/include
ifeq ($(shell uname -m),arm64)
CXXFLAGS += -mcpu=native
else
CXXFLAGS += -march=native
endif
LDLIBS := -L.local/onnx/lib -lonnxruntime -pthread
ifeq ($(shell uname),Darwin)
LDLIBS += -Wl,-rpath,@executable_path/../.local/onnx/lib
else
LDLIBS += -Wl,-rpath,'$$ORIGIN/../.local/onnx/lib'
endif
CORE := build/lbr.o build/game.o build/river.o build/solver.o build/decision.o build/common.o
.PHONY: all clean setup test
all: build/hu build/mine
setup:
	bash tools/setup_json.sh
	python3 tools/setup_model.py
build:
	mkdir -p $@
build/%.o: src/%.cpp | build
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) -c $< -o $@
build/hu: $(CORE) build/main.o build/arena.o build/cfr.o
	$(CXX) $^ $(LDLIBS) -o $@
build/game_test: tests/game_test.cpp build/game.o
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) -o $@
build/solver_test: tests/solver_test.cpp build/solver.o build/game.o
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) -o $@
build/river_test: tests/river_test.cpp build/river.o build/game.o
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) $(LDLIBS) -o $@
build/small_games: tests/small_games.cpp | build
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $< -o $@
TEST_MODEL := $(if $(wildcard .local/models/river-compact.onnx),.local/models/river-compact.onnx,.local/models/river.onnx)
test: build/hu build/mine build/lbr_test build/controller_test build/game_test build/river_test build/solver_test build/small_games
	build/game_test
	build/river_test
	build/solver_test
	build/small_games
	build/controller_test $(TEST_MODEL)
	build/lbr_test $(TEST_MODEL)
	python3 tests/system_test.py
	python3 tests/evaluate_test.py
	python3 tests/mine_test.py
clean:
	rm -rf build
-include $(wildcard build/*.d)

build/lbr_test: tests/lbr_test.cpp build/lbr.o build/game.o build/river.o
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) $(LDLIBS) -o $@

build/decision_test.o: src/decision.cpp | build
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) -DHU_TEST_MEMORY -c $< -o $@
build/controller_test: tests/controller_test.cpp $(filter-out build/decision.o,$(CORE)) build/decision_test.o
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) -DHU_TEST_MEMORY $(filter %.cpp %.o,$^) $(LDLIBS) -o $@
build/mine: tools/mine.cpp build/game.o build/common.o
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) -o $@

build/river_audit: tools/river_audit.cpp build/game.o build/river.o build/solver.o build/common.o
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) $(LDLIBS) -o $@
build/river_audit_verify: tests/river_audit_verify.cpp build/game.o build/river.o build/common.o
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) $(LDLIBS) -o $@
build/cfr_menu_test: tests/cfr_menu.cpp build/game.o build/common.o build/cfr.o
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) -o $@
build/cfr_deals: tests/cfr_deals.cpp build/game.o build/common.o
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) -o $@
.PHONY: release-test slumbot-test
build/slumbot_player: tools/slumbot_player.cpp build/game.o build/river.o build/common.o
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) $(LDLIBS) -o $@
release-test:
	python3 -B tests/version_archive_test.py
	python3 -B tests/version_card_test.py
	python3 -B tests/scenarios_test.py
	python3 -B tests/import_reference_test.py
slumbot-test: build/slumbot_player
	python3 -B tests/slumbot_replay.py --self-test
	python3 -B tests/slumbot_report_test.py
	python3 -B tests/slumbot_segments_test.py
	.local/graph/bin/python -B tests/slumbot_player_test.py
.PHONY: eval-tools eval-test
eval-tools: build/hu build/mine build/river_audit build/river_audit_verify build/cfr_deals build/cfr_menu_test
eval-test: eval-tools test
	build/river_audit --self-test
	python3 tests/performance_gate_test.py
	python3 tests/scorecard_test.py
	.local/cfr-env/bin/python tests/cfr_cache_test.py
	.local/cfr-env/bin/python tests/cfr_exact_test.py
	.local/cfr-env/bin/python tests/cfr_menu_test.py

build/measure_core: tools/measure_core.cpp $(CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) $(LDLIBS) -o $@
.PHONY: io-bench
io-bench: build/hu build/measure_core
	python3 tools/measure_io.py $(TEST_MODEL)

build/defense_fixtures: tests/defense_fixtures.cpp build/game.o build/common.o
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) -o $@
.PHONY: defense-test
defense-test: build/hu build/solver_test build/controller_test build/river_audit build/defense_fixtures
	build/solver_test
	build/controller_test $(TEST_MODEL)
	build/river_audit --self-test
	python3 -B tests/defense_test.py
	python3 -B tests/defense_validation_test.py
	python3 -B tests/river_sample_test.py
	python3 -B tests/performance_gate_test.py
build/river_reach: tests/river_reach.cpp build/game.o build/river.o build/common.o
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) $(LDLIBS) -o $@

.PHONY: conditional-reach
conditional-reach: build/river_reach
	@python3 -B -c 'import sys;sys.path.insert(0,"tools");import scorecard as s; s.require(s.digest(s.ROOT/s.OPPONENT)==s.BASE and s.digest(s.ROOT/"tests/river_audit_ranges.json")==s.RANGES,"unexpected model or fixtures")'
	@build/river_reach
build/river_sample: tools/river_sample.cpp build/game.o build/river.o build/common.o
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) $(LDLIBS) -o $@

build/defense_offline: tools/defense_offline.cpp build/game.o build/river.o build/solver.o build/common.o
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) $(LDLIBS) -o $@

.PHONY: defense-offline-test
defense-offline-test: build/defense_offline
	python3 -B tests/defense_offline_test.py

build/range_memory: tools/range_memory.cpp build/game.o build/river.o build/common.o
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) $(LDLIBS) -o $@

.PHONY: memory-test
memory-test: build/controller_test build/hu
	build/controller_test $(TEST_MODEL)
	python3 -B tests/memory_compare_test.py
	python3 -B tests/defense_test.py

# Separate objects and executables keep instrumented builds out of scorecards.
SAN_FLAGS := -O1 -gline-tables-only -fno-omit-frame-pointer -fsanitize=address,undefined -fno-sanitize-recover=all
SAN_CORE := $(patsubst build/%.o,build/san-%.o,$(filter-out build/decision.o,$(CORE)))
build/san-%.o: src/%.cpp | build
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(SAN_FLAGS) -c $< -o $@
build/san-decision_test.o: src/decision.cpp | build
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(SAN_FLAGS) -DHU_TEST_MEMORY -c $< -o $@
build/controller_san: tests/controller_test.cpp $(SAN_CORE) build/san-decision_test.o
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(SAN_FLAGS) -DHU_TEST_MEMORY $(filter %.cpp %.o,$^) $(LDLIBS) -o $@
build/hu_san: $(SAN_CORE) build/san-decision.o build/san-main.o build/san-arena.o build/san-cfr.o
	$(CXX) $(SAN_FLAGS) $^ $(LDLIBS) -o $@
build/solver_san: tests/solver_test.cpp build/san-solver.o build/san-game.o
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(SAN_FLAGS) $(filter %.cpp %.o,$^) -o $@
build/opening_guard_san: tests/opening_guard_test.cpp build/san-solver.o build/san-game.o
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(SAN_FLAGS) $< $(filter %.o,$^) -o $@
.PHONY: memory-sanitize
# ASan holds freed allocations in each worker. Keep its quarantine small
# enough to exercise the solver with the unmodified 512 MiB warning guard.
memory-sanitize: export ASAN_OPTIONS := quarantine_size_mb=16:thread_local_quarantine_size_kb=256:malloc_context_size=12$(if $(ASAN_OPTIONS),:$(ASAN_OPTIONS))
memory-sanitize: build/controller_san build/hu_san build/solver_san build/opening_guard_san
	build/solver_san
	build/opening_guard_san
	build/controller_san $(TEST_MODEL)
	HU_TEST_ENGINE=build/hu_san python3 -B tests/defense_test.py

build/mix_audit: tools/mix_audit.cpp build/game.o build/river.o build/solver.o build/common.o
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $< $(filter %.o,$^) $(LDLIBS) -o $@

.PHONY: strength-test
strength-test: build/mix_audit build/solver_test build/controller_test build/hu
	build/solver_test
	build/mix_audit --self-test
	build/controller_test $(TEST_MODEL)
	python3 -B tests/strength_review_test.py
	python3 -B tests/cfr_pool_test.py
	python3 -B tests/mix_study_test.py
	python3 -B tests/defense_test.py

build/plan_audit: tools/plan_audit.cpp build/game.o build/river.o build/solver.o build/common.o
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $< $(filter %.o,$^) $(LDLIBS) -o $@

.PHONY: plan-test
plan-test: build/plan_audit build/solver_test build/mix_audit build/river_audit
	build/solver_test
	build/river_audit --self-test
	build/mix_audit --self-test
	build/plan_audit --self-test

build/expanded_audit: tools/expanded_audit.cpp build/game.o build/river.o build/solver.o build/common.o
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $< $(filter %.o,$^) $(LDLIBS) -o $@

build/plan_fixed: tools/plan_fixed.cpp build/game.o build/river.o build/solver.o build/common.o
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $< $(filter %.o,$^) $(LDLIBS) -o $@

.PHONY: live-plan-test
live-plan-test: plan-test build/controller_test build/expanded_audit build/plan_fixed build/mine build/hu
	build/expanded_audit --self-test
	build/plan_fixed --self-test
	build/controller_test $(TEST_MODEL)
	python3 -B tests/plan_match_test.py
	python3 -B tests/expanded_study_test.py

build/opening_guard_test: tests/opening_guard_test.cpp build/game.o build/solver.o
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $< $(filter %.o,$^) -o $@

# The offline evaluator includes the frozen arena scripts directly. Discard
# the live arena and its worker dependencies, keeping the opponent unchanged.
ifeq ($(shell uname),Darwin)
STRESS_LD := -Wl,-dead_strip
else
STRESS_LD := -ffunction-sections -Wl,--gc-sections
endif
build/river_stress: tools/river_stress.cpp build/game.o build/river.o build/solver.o build/common.o
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $< $(filter %.o,$^) $(LDLIBS) $(STRESS_LD) -o $@

.PHONY: robust-test
robust-test: live-plan-test build/opening_guard_test build/river_stress
	build/opening_guard_test
	build/river_stress --self-test
	python3 -B tests/river_stress_test.py

# Standalone room research. No ONNX, HU100 strategy or scorecard dependency.
.PHONY: wepoker9-test wepoker9-trainer-test wepoker9-check
WPK9_CORE := build/multi_settlement.o build/multi_betting.o build/game.o
build/wepoker9: tools/wepoker9.cpp build/multi_search.o build/common.o $(WPK9_CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) -o $@
build/wepoker9_texture: tests/wepoker9_texture.cpp build/game.o
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) -o $@
build/wepoker9_equity: tests/wepoker9_equity.cpp build/common.o $(WPK9_CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) -o $@
build/wepoker9_continuation: tests/wepoker9_continuation.cpp build/common.o $(WPK9_CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) -o $@
build/wepoker9_train: tools/wepoker9_train.cpp $(WPK9_CORE) include/multi/blueprint.hpp
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) -o $@
build/wepoker9_equities: tools/wepoker9_equities.cpp build/game.o
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) -o $@
build/wepoker9_settlement: tests/wepoker9_settlement.cpp $(WPK9_CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) -o $@
build/wepoker9_threshold: tests/wepoker9_threshold.cpp build/multi_betting.o
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) -o $@
build/wepoker9_replay: tools/wepoker9_replay.cpp build/multi_betting.o build/common.o build/game.o
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) -o $@
build/wepoker9_pots: tests/wepoker9_pots.cpp build/game.o build/multi_betting.o
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) -o $@
wepoker9-test: build/wepoker9_continuation build/wepoker9_texture build/wepoker9_equity build/wepoker9_pots build/wepoker9_replay build/wepoker9_settlement build/wepoker9_threshold build/wepoker9
	build/wepoker9_continuation
	build/wepoker9_texture
	build/wepoker9_equity
	build/wepoker9_settlement
	build/wepoker9_threshold
	build/wepoker9_pots </dev/null
	python3 -B tests/wepoker9_draft_test.py
	python3 -B tests/wepoker9_replay_test.py
	python3 -B tests/wepoker9_engine_test.py
	python3 -B tests/wepoker9_search_test.py
	python3 -B tests/wepoker9_multiway_test.py
	python3 -B tests/wepoker9_history_test.py
	python3 -B tests/wepoker9_research_test.py
	python3 -B tests/scenarios_test.py
TRAINER_DIR ?= ../TexasHoldem-Trainer
wepoker9-trainer-test: wepoker9-test
	node tests/wepoker9_trainer.mjs "$(TRAINER_DIR)"
	node tests/wepoker9_design.mjs "$(TRAINER_DIR)"
	node tests/wepoker9_adapter.mjs "$(TRAINER_DIR)"
	node tests/wepoker9_ponder.mjs "$(TRAINER_DIR)"
	node tests/wepoker9_league.mjs "$(TRAINER_DIR)"
	node tests/wepoker9_table.mjs "$(TRAINER_DIR)"
	node tests/wepoker9_population.mjs "$(TRAINER_DIR)"
	node tests/wepoker9_adapt.mjs
	node tests/wepoker9_rating.mjs
	node tests/wepoker9_arena.mjs "$(TRAINER_DIR)"
wepoker9-check: wepoker9-trainer-test
	node tests/wepoker9_roster.mjs
	node tests/wepoker9_stats.mjs
	node tests/wepoker9_insurance.mjs
	node tests/wepoker9_worker.mjs --engine
	node tests/wepoker9_book.mjs
	node tests/wepoker9_session.mjs
	node tests/wepoker9_shadow.mjs
	node tools/wepoker9_demo.mjs "$(TRAINER_DIR)"
	node tools/wepoker9_match.mjs "$(TRAINER_DIR)"

# Isolated headless Trainer acceptance. No changes to the HU100 or WPK9 defaults.
VISION_TRAINER := $(if $(wildcard $(TRAINER_DIR)/src/friends/Room.tsx),$(abspath $(TRAINER_DIR)),$(HOME)/Documents/TexasHoldem-Trainer)
.PHONY: vision-unit vision-browser vision-check vision-mac-offline
vision-unit: build/wepoker9 build/wepoker9_replay
	@set -e; for unit in contracts room room-score aggregate tracker journal guard permit suite replay native-driver; do \
		TRAINER_DIR="$(VISION_TRAINER)" node tests/vision-$$unit.mjs; \
	done
vision-browser: vision-unit
	TRAINER_DIR="$(VISION_TRAINER)" node tests/vision-browser.mjs
vision-check: vision-browser
	TRAINER_DIR="$(VISION_TRAINER)" node tests/vision-scenarios.mjs
	TRAINER_DIR="$(VISION_TRAINER)" node tests/vision-research.mjs
vision-mac-offline:
	bash vision/macos/build.sh --test

build/range_panel: tools/range_panel.cpp build/game.o build/river.o build/solver.o build/common.o
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $< $(filter %.o,$^) $(LDLIBS) $(STRESS_LD) -o $@

.PHONY: range-panel-test
range-panel-test: build/range_panel
	build/range_panel --self-test
	python3 -B tests/range_panel_test.py

build/multi_audit: tools/multi_audit.cpp build/game.o build/river.o build/solver.o build/common.o
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $< $(filter %.o,$^) $(LDLIBS) $(STRESS_LD) -o $@

build/slumbot_multi: tools/slumbot_multi.cpp $(CORE) | build/hu
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $< $(filter %.o,$^) $(LDLIBS) -o $@

build/multi_range_test: tests/multi_range_test.cpp build/game.o build/solver.o build/common.o
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $< $(filter %.o,$^) -o $@

.PHONY: multi-test
multi-test: build/multi_range_test build/multi_audit build/slumbot_multi
	build/multi_range_test
	build/multi_audit --self-test
	python3 -B tools/multi_audit.py --self-test
	python3 -B tests/slumbot_pair16_test.py
	python3 -B tests/plan_match_test.py
	python3 -B tests/performance_gate_test.py
	python3 -B tests/evaluate_test.py
