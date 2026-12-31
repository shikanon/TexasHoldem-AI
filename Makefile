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
build/wpk2_guard4: tools/wpk9_guard/worker.cpp build/common.o $(WPK9_CORE) $(foreach d,v2 field history,$(wildcard include/wpk9_$(d)/*.hpp))
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) -DWPK2_ENDGAME $(filter %.cpp %.o,$^) -o $@
build/wpk2_focus: tools/wpk9_focus/worker.cpp build/common.o $(WPK9_CORE) $(foreach d,v2 field history,$(wildcard include/wpk9_$(d)/*.hpp))
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) -DWPK2_ENDGAME $(filter %.cpp %.o,$^) -o $@
.PHONY: wpk2-focus-build wpk2-focus-check
wpk2-focus-build: wpk2-guard-build build/wpk2_focus
wpk2-focus-check: wpk2-focus-build build/wpk2_referee build/wpk2e
	node tests/wpk2_focus_calibration.mjs
	node tools/wpk9_focus/calibrate.mjs check
	node tests/wpk2_focus_worker.mjs
	node tests/wpk2_focus_policy.mjs
	node tests/wpk2_focus_trial.mjs
	node tests/wpk2_focus_play.mjs
	node tests/wpk2_focus_shadow.mjs
	node tools/wpk9_focus/report.mjs check
	node tests/wpk2_focus_report.mjs
	node tools/wpk9_focus/shadow.mjs check
	node tools/wpk9_focus/runouts.mjs check
	node tools/wpk9_focus/tables.mjs check
.PHONY: wpk2-selective-check
wpk2-selective-check: wpk2-focus-build build/wpk2_referee build/wpk2e
	node tests/wpk2_selective_layers.mjs
	node tools/wpk9_selective/ablation.mjs check
	node tests/wpk2_selective_ablation.mjs
	node tools/wpk9_selective/loss.mjs check
	node tools/wpk9_selective/choose.mjs check
	node tests/wpk2_selective_policy.mjs
	node tests/wpk2_selective_trial.mjs
	node tests/wpk2_selective_play.mjs
	node tools/wpk9_selective/report.mjs check
	node tests/wpk2_selective_report.mjs
	node tools/wpk9_selective/recovery.mjs check
	node tests/wpk2_selective_recovery.mjs
	node tools/wpk9_selective/runouts.mjs check
	node tools/wpk9_selective/branch.mjs check
	node tests/wpk2_selective_branch.mjs
	node tools/wpk9_selective/tables.mjs check
.PHONY: wpk2-guard-build
wpk2-guard-build: wpk2-context-build build/wpk2_guard4
build/wpk2_guard_ablation: tools/wpk9_guard/ablation.cpp tools/wpk9_context/continuation.hpp $(WPK9_CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) -DWPK2_ENDGAME $(filter %.cpp %.o,$^) -o $@
.PHONY: wpk2-guard-check
wpk2-guard-check: wpk2-guard-build build/wpk2_referee build/wpk2e build/wpk2_guard_ablation
	node tests/wpk2_guard_drift.mjs
	node tests/wpk2_guard_edge.mjs
	node tests/wpk2_guard_trial.mjs
	node tests/wpk2_guard_policy.mjs
	node tests/wpk2_guard_play.mjs
	node tests/wpk2_guard_ablation.mjs
	node tools/wpk9_guard/ablation.mjs check
	node tests/wpk2_guard_diagnose.mjs
	node tools/wpk9_guard/diagnose.mjs check
	node tools/wpk9_guard/report.mjs check
	node tests/wpk2_guard_report.mjs
	node tools/wpk9_guard/tables.mjs check
wpk2-play wpk2-package wpk2-play-check: build/wpk2_guard4 build/wpk2_focus
.PHONY: wpk2-response-check
wpk2-response-check: wpk2-guard-build build/wpk2_referee build/wpk2e
	node tests/wpk2_response_policy.mjs
	node tests/wpk2_response_trial.mjs
	node tools/wpk9_response/report.mjs check
	node tests/wpk2_response_report.mjs
	node tests/wpk2_response_branch.mjs
	node tools/wpk9_response/path.mjs check
	node tools/wpk9_response/tables.mjs check
build/wpk2_context: tools/wpk9_context/worker.cpp tools/wpk9_context/continuation.hpp build/common.o $(WPK9_CORE) $(foreach d,v2 field table history fusion,$(wildcard include/wpk9_$(d)/*.hpp))
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) -DWPK2_ENDGAME $(filter %.cpp %.o,$^) -o $@
build/wpk2_context_continuation: tests/wpk2_context_continuation.cpp tools/wpk9_context/continuation.hpp $(WPK9_CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) -DWPK2_ENDGAME $(filter %.cpp %.o,$^) -o $@
.PHONY: wpk2-context-build wpk2-context-check
wpk2-context-build: build/wpk2_context build/wpk2_fusion build/wpk2_memory build/wpk2_offline build/wpk9_search build/wepoker9 build/wpk2_public build/wpk2_public_study
wpk2-play wpk2-package wpk2-play-check: build/wpk2_context
wpk2-context-check: wpk2-context-build build/wpk2_context_continuation build/wpk2_referee build/wpk2e
	build/wpk2_context_continuation
	node tests/wpk2_context_predict.mjs
	node tests/wpk2_context_stats.mjs
	node tests/wpk2_context_external.mjs
	node tools/wpk9_context/external.mjs check
	node tests/wpk2_context_branch.mjs
	node tests/wpk2_context.mjs
	node tests/wpk2_context_play.mjs
	node tools/wpk9_context/report.mjs check
	node tests/wpk2_context_report.mjs
	node tools/wpk9_context/tables.mjs check
WPK2_RETRY := build/wpk2_retry_headers
$(WPK2_RETRY)/%.hpp: include/%.hpp tools/wpk9_retry/overlay.py
	python3 -B tools/wpk9_retry/overlay.py $*.hpp
build/wpk2_retry: tools/wpk9_v2/worker.cpp build/common.o $(WPK9_CORE) $(WPK2_RETRY)/wpk9_v2/resolve.hpp
	$(CXX) -I$(WPK2_RETRY) $(CPPFLAGS) $(CXXFLAGS) -DWPK2_RESOLVE -DWPK2_ENDGAME $(filter %.cpp %.o,$^) -o $@
build/wpk2_retry_fusion: tools/wpk9_fusion/worker.cpp build/common.o $(WPK9_CORE) $(WPK2_RETRY)/wpk9_v2/resolve.hpp $(WPK2_RETRY)/wpk9_field/search.hpp
	$(CXX) -I$(WPK2_RETRY) $(CPPFLAGS) $(CXXFLAGS) -DWPK2_ENDGAME $(filter %.cpp %.o,$^) -o $@
.PHONY: wpk2-retry-check wpk2-retry-demo
wpk2-retry-check: build/wpk2e build/wpk2_fusion build/wpk2_memory build/wpk2_retry build/wpk2_retry_fusion
	node tools/wpk9_retry/audit.mjs smoke
wpk2-retry-demo: build/wpk2_retry_fusion build/wpk2_memory build/wpk2_public
	node tools/wpk9_retry/cli.mjs < versions/wpk9-v2/examples/session.jsonl
build/wpk2_drift: tools/wpk9_drift/measure.cpp include/wpk9_drift/filter.hpp $(WPK9_CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) -o $@
build/wpk2_guard: tools/wpk9_drift/transfer.cpp include/wpk9_drift/guard.hpp include/wpk9_drift/filter.hpp $(WPK9_CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) -o $@
build/wpk2_recall_data: tools/wpk9_recall/collect.cpp include/wpk9_recall/retention.hpp $(WPK9_CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) -o $@
build/wpk2_recall_score: tools/wpk9_recall/score.cpp include/wpk9_recall/retention.hpp | build
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $< -o $@
build/wpk2_recall_public: tools/wpk9_recall/public.cpp include/wpk9_recall/retention.hpp $(WPK9_CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) -o $@
build/wpk2_recall: tools/wpk9_recall/update.cpp include/wpk9_recall/retention.hpp | build
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $< -o $@
build/wpk2_history_update: tools/wpk9_drift/update.cpp include/wpk9_drift/guard.hpp include/wpk9_drift/filter.hpp | build
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $< -o $@
build/wpk2_drift_test: tests/wpk2_drift.cpp include/wpk9_drift/filter.hpp | build
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $< -o $@
.PHONY: wpk2-drift-check
wpk2-drift-check: build/wpk2_drift build/wpk2_drift_test build/wpk2_guard build/wpk2_history_update
	build/wpk2_drift_test
	node tests/wpk2_drift.mjs
build/wpk2_blockers: tools/wpk9_blockers/probe.cpp build/common.o $(WPK9_CORE) include/wpk9_blockers/cavity.hpp
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) -DWPK2_ENDGAME $(filter %.cpp %.o,$^) -o $@
build/wpk2_blockers_test: tests/wpk2_blockers.cpp include/wpk9_blockers/cavity.hpp | build
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $< -o $@
.PHONY: wpk2-blockers-check
wpk2-blockers-check: build/wpk2_blockers build/wpk2_blockers_test
	build/wpk2_blockers_test
build/wpk2_joint_audit: tools/wpk9_joint/audit.cpp $(WPK9_CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) -o $@
build/wpk2_adaptive: tools/wpk9_bayes/adaptive.cpp build/common.o $(WPK9_CORE) $(foreach d,v2 field table history fusion,$(wildcard include/wpk9_$(d)/*.hpp))
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) -DWPK2_ENDGAME $(filter %.cpp %.o,$^) -o $@
build/wpk2_hybrid: tools/wpk9_hybrid/worker.cpp build/common.o $(WPK9_CORE) $(foreach d,v2 field table history fusion,$(wildcard include/wpk9_$(d)/*.hpp))
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) -DWPK2_ENDGAME $(filter %.cpp %.o,$^) -o $@
build/wpk2_recalibrated: tools/wpk9_recalibrated/worker.cpp build/common.o $(WPK9_CORE) $(foreach d,v2 field table history fusion,$(wildcard include/wpk9_$(d)/*.hpp))
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) -DWPK2_ENDGAME $(filter %.cpp %.o,$^) -o $@
build/wpk2_offline: tools/wpk9_offline/worker.cpp $(wildcard tools/wpk9_offline/*.hpp) build/common.o $(WPK9_CORE) $(foreach d,v2 field table history fusion,$(wildcard include/wpk9_$(d)/*.hpp))
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) -DWPK2_ENDGAME $(filter %.cpp %.o,$^) -o $@
build/wpk2_fusion: tools/wpk9_fusion/worker.cpp build/common.o $(WPK9_CORE) $(foreach d,v2 field table history fusion,$(wildcard include/wpk9_$(d)/*.hpp))
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) -DWPK2_ENDGAME $(filter %.cpp %.o,$^) -o $@
build/wpk2_memory: tools/wpk9_fusion/update.cpp $(foreach d,v2 history drift fusion,$(wildcard include/wpk9_$(d)/*.hpp)) | build
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $< -o $@
build/wpk2_combined: tools/wpk9_combined/worker.cpp build/common.o $(WPK9_CORE) $(foreach d,v2 field table history,$(wildcard include/wpk9_$(d)/*.hpp))
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) -DWPK2_ENDGAME $(filter %.cpp %.o,$^) -o $@
build/wpk2_referee: tools/wpk9_play/referee.cpp build/common.o $(WPK9_CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) -o $@
build/wpk2_field: tools/wpk9_field/worker.cpp build/common.o $(WPK9_CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) -DWPK2_ENDGAME $(filter %.cpp %.o,$^) -o $@
build/wpk2_future: tools/wpk9_field/continuation.cpp build/common.o $(WPK9_CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) -DWPK2_ENDGAME $(filter %.cpp %.o,$^) -o $@
build/wpk2_gated: tools/wpk9_field/continuation.cpp build/common.o $(WPK9_CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) -DWPK2_ENDGAME -DWPK2_FAST $(filter %.cpp %.o,$^) -o $@
build/wpk2_public: tools/wpk9_session/public.cpp build/common.o $(WPK9_CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) -o $@
build/wpk2_table_data: tools/wpk9_table/generate.cpp $(WPK9_CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) -o $@
build/wpk2_table_score: tools/wpk9_table/score.cpp $(WPK9_CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) -o $@
build/wpk2_table: tools/wpk9_table/worker.cpp build/common.o $(WPK9_CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) -o $@
build/wpk2_river: tools/wpk9_river/worker.cpp build/common.o $(WPK9_CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) -DWPK2_ENDGAME $(filter %.cpp %.o,$^) -o $@
build/wpk2_river_test: tests/wpk2_river.cpp $(WPK9_CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) -DWPK2_ENDGAME $(filter %.cpp %.o,$^) -o $@
build/wpk2_bracket: tools/wpk9_defense/bracket.cpp build/common.o $(WPK9_CORE) $(wildcard include/wpk9_river/*.hpp)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) -DWPK2_ENDGAME $(filter %.cpp %.o,$^) -o $@
build/wpk2_three: tools/wpk9_defense/three.cpp build/common.o $(WPK9_CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) -DWPK2_ENDGAME $(filter %.cpp %.o,$^) -o $@
build/wpk2_balance: tools/wpk9_balance/worker.cpp build/common.o $(WPK9_CORE) $(foreach d,v2 field history river balance,$(wildcard include/wpk9_$(d)/*.hpp))
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) -DWPK2_ENDGAME $(filter %.cpp %.o,$^) -o $@
build/wpk2_envelope.cpp: tools/wpk9_envelope/overlay.py tools/wpk9_balance/worker.cpp | build
	python3 -B tools/wpk9_envelope/overlay.py
build/wpk2_envelope: build/wpk2_envelope.cpp build/common.o $(WPK9_CORE) $(foreach d,v2 field history river balance envelope,$(wildcard include/wpk9_$(d)/*.hpp))
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) -DWPK2_ENDGAME $(filter %.cpp %.o,$^) -o $@
build/wpk2_river_measure: tools/wpk9_river/measure.cpp build/common.o $(WPK9_CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) -DWPK2_ENDGAME $(filter %.cpp %.o,$^) -o $@
build/wpk2_make_equity: tools/wpk9_precision/table.cpp build/game.o
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) -o $@
build/wpk2_precise: tools/wpk9_precision/worker.cpp build/common.o $(WPK9_CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) -DWPK2_ENDGAME $(filter %.cpp %.o,$^) -o $@
build/wpk2_precision_test: tests/wpk2_precision.cpp $(WPK9_CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) -DWPK2_ENDGAME $(filter %.cpp %.o,$^) -o $@

build/wpk2_predict: tools/wpk9_phh/predict.cpp $(WPK9_CORE) $(foreach d,v2 history drift fusion,$(wildcard include/wpk9_$(d)/*.hpp))
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) -o $@
build/wpk2_phh: tools/wpk9_phh/pool.cpp $(WPK9_CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) -o $@
build/wpk2_public_study: tools/wpk9_public_study/replay.cpp $(WPK9_CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) -o $@
.PHONY: wpk2-public-study-check
wpk2-public-study-check: build/wpk2_public_study
	python3 -B tests/wpk2_public_study.py
	node tools/wpk9_public_study/score.mjs check

build/wpk2_sessions: tools/wpk9_history/sessions.cpp $(WPK9_CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) -pthread -o $@
build/wpk2_history: tools/wpk9_history/worker.cpp build/common.o $(WPK9_CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) -DWPK2_ENDGAME $(filter %.cpp %.o,$^) -o $@
build/wpk2_actions: tools/wpk9_v2/actions.cpp $(WPK9_CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) -pthread -o $@
build/wpk2_deals: tools/wpk9_v2/deals.cpp $(WPK9_CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) -pthread -o $@
build/wpk2_arena: tools/wpk9_v2/arena.cpp $(WPK9_CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) -pthread -o $@
build/wpk2_cards: tests/wpk2_cards.cpp build/game.o
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) -o $@
build/wpk2_core: tests/wpk2_core.cpp $(WPK9_CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) -o $@
build/wpk2_range_test: tools/wpk9_v2/range_test.cpp $(WPK9_CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) -o $@
build/wpk2_runouts: tools/wpk9_v2/runouts.cpp build/common.o $(WPK9_CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) -o $@
build/wpk2_teacher: tools/wpk9_v2/teacher.cpp $(WPK9_CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) -DWPK2_ENDGAME $(filter %.cpp %.o,$^) -pthread -o $@
build/wpk2_odds: tools/wpk9_v2/odds.cpp build/game.o
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) -pthread -o $@
build/wpk2: tools/wpk9_v2/worker.cpp build/common.o $(WPK9_CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) -o $@
build/wpk2r: tools/wpk9_v2/worker.cpp build/common.o $(WPK9_CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) -DWPK2_RESOLVE $(filter %.cpp %.o,$^) -o $@
build/wpk2e: tools/wpk9_v2/worker.cpp build/common.o $(WPK9_CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) -DWPK2_RESOLVE -DWPK2_ENDGAME $(filter %.cpp %.o,$^) -o $@
.PHONY: wpk2 wpk2-train-tools wpk2-check wpk2-demo wpk2-verify wpk2-lab-check wpk2-match wpk2-history-check wpk2-precision-check wpk2-river-check wpk2-table-tools
wpk2-table-tools: build/wpk2_table_data build/wpk2_table_score build/wpk2_table
.PHONY: wpk2-table-check wpk2-session-check wpk2-session-demo wpk2-research-check wpk2-package
wpk2-table-check: wpk2-table-tools build/wpk2e
	python3 -B tools/wpk9_table/assess.py --verify
	node tests/wpk2_table.mjs
wpk2-session-check: build/wpk2e build/wpk2_history build/wpk2_public
	node tests/wpk2_session.mjs
wpk2-session-demo: build/wpk2e build/wpk2_history build/wpk2_public
	node tools/wpk9_session/cli.mjs < versions/wpk9-v2/examples/session.jsonl
.PHONY: wpk2-field-check wpk2-play wpk2-play-check wpk2-combined-check wpk2-combined-demo
wpk2-combined-check: build/wpk2_combined build/wpk2_field build/wpk2_history build/wpk2_table build/wpk2e build/wpk2_public
	node tests/wpk2_combined.mjs
wpk2-combined-demo: build/wpk2_combined build/wpk2_public
	node tools/wpk9_combined/cli.mjs < versions/wpk9-v2/examples/combined.jsonl
.PHONY: wpk2-fusion-check wpk2-fusion-demo
wpk2-fusion-check: build/wpk2_memory build/wpk2_fusion build/wpk2_combined build/wpk2_public
	node tests/wpk2_fusion.mjs
wpk2-fusion-demo: build/wpk2_memory build/wpk2_fusion build/wpk2_public
	node tools/wpk9_fusion/runtime.mjs < versions/wpk9-v2/examples/session.jsonl
.PHONY: wpk2-balance-check wpk2-balance-demo
wpk2-balance-check: build/wpk2_balance build/wpk2_memory build/wpk2_fusion build/wpk2_public
	node tests/wpk2_balance.mjs
wpk2-balance-demo: build/wpk2_balance build/wpk2_memory build/wpk2_fusion build/wpk2_public
	node tools/wpk9_balance/play.mjs < versions/wpk9-v2/examples/balance.jsonl
.PHONY: wpk2-pool-check wpk2-pool-demo wpk2-recall-check wpk2-recall-demo
wpk2-recall-check: build/wpk2_retry_fusion build/wpk2_memory build/wpk2_balance build/wpk2_public build/wpk2_recall build/wpk2_recall_score build/wpk2_recall_public build/wpk2_recall_data
	node tests/wpk2_recall.mjs
wpk2-recall-demo: build/wpk2_retry_fusion build/wpk2_memory build/wpk2_balance build/wpk2_public build/wpk2_recall
	node tools/wpk9_recall/play.mjs < versions/wpk9-v2/examples/session.jsonl
.PHONY: wpk2-envelope-check wpk2-envelope-demo
wpk2-envelope-check: build/wpk2_envelope build/wpk2_retry_fusion build/wpk2_balance build/wpk2_memory build/wpk2_public build/wpk2_recall
	node tests/wpk2_envelope.mjs
wpk2-envelope-demo: build/wpk2_envelope build/wpk2_retry_fusion build/wpk2_balance build/wpk2_memory build/wpk2_public build/wpk2_recall
	node tools/wpk9_envelope/play.mjs < versions/wpk9-v2/examples/balance.jsonl
.PHONY: wpk2-selector-check wpk2-selector-demo
wpk2-selector-check: build/wpk2_retry_fusion build/wpk2_memory build/wpk2_public build/wpk2_combined
	node tests/wpk2_selector.mjs
wpk2-selector-demo: build/wpk2_retry_fusion build/wpk2_memory build/wpk2_public
	node tools/wpk9_selector/play.mjs < versions/wpk9-v2/examples/selector.jsonl
wpk2-pool-check: build/wpk2_retry_fusion build/wpk2_memory build/wpk2_balance build/wpk2_public build/wpk2_referee wpk2-recall-check wpk2-envelope-check wpk2-selector-check
	node tests/wpk2_finalist.mjs
	node tests/wpk2_transfer.mjs
	node tests/wpk2_generations.mjs
	node tests/wpk2_pool.mjs
wpk2-pool-demo: build/wpk2_retry_fusion build/wpk2_memory build/wpk2_balance build/wpk2_public
	node tools/wpk9_pool/play.mjs river < versions/wpk9-v2/examples/balance.jsonl
wpk2-play: build/wpk2e build/wpk2_referee build/wpk2_combined build/wpk2_public build/wpk2_memory build/wpk2_fusion build/wpk2_balance build/wpk2_retry_fusion build/wpk2_recall build/wpk2_envelope build/wpk2_adaptive build/wpk2_hybrid build/wpk2_recalibrated build/wpk2_offline
	node tools/wpk9_play/server.mjs --open
.PHONY: wpk2-bayes-check
wpk2-bayes-check: build/wpk2e build/wpk2_referee build/wpk2_combined build/wpk2_public build/wpk2_memory build/wpk2_fusion build/wpk2_balance build/wpk2_retry_fusion build/wpk2_recall build/wpk2_envelope build/wpk2_adaptive build/wpk2_hybrid build/wpk2_recalibrated build/wpk2_offline
	node tests/wpk2_bayes_events.mjs
	node tests/wpk2_bayes.mjs
	node tests/wpk2_bayes_play.mjs
	node tests/wpk2_bayes_reports.mjs
	node tests/wpk2_adaptive.mjs
	node tests/wpk2_adaptive_play.mjs
	node tests/wpk2_adaptive_reports.mjs
	node tools/wpk9_bayes/adaptive_match.mjs check
.PHONY: wpk2-hybrid-check wpk2-hybrid-build
wpk2-hybrid-build: build/wpk2_hybrid build/wpk2_fusion build/wpk2_memory build/wpk2_public build/wpk2_referee build/wpk2e build/wpk9_search build/wepoker9 build/wpk2_runouts
wpk2-hybrid-check: build/wpk2_hybrid build/wpk2_public build/wpk2_referee build/wpk2e
	node tests/wpk2_hybrid.mjs
	node tests/wpk2_hybrid_play.mjs
	node tests/wpk2_hybrid_score.mjs verify
	node tools/wpk9_hybrid/report.mjs check
	node tests/wpk2_hybrid_reports.mjs
.PHONY: wpk2-recalibrated-check wpk2-recalibrated-build
wpk2-recalibrated-build: wpk2-hybrid-build build/wpk2_recalibrated
wpk2-recalibrated-check: build/wpk2_recalibrated build/wpk2_public build/wpk2_referee build/wpk2e
	node tools/wpk9_recalibrated/fit.mjs check
	node tests/wpk2_recalibrated.mjs
	node tests/wpk2_recalibrated_online.mjs
	node tests/wpk2_recalibrated_play.mjs
	node tests/wpk2_recalibrated_analysis.mjs reports/wpk9-recalibrated-analysis.json
	node tools/wpk9_recalibrated/report.mjs check
	node tools/wpk9_recalibrated/online_report.mjs check
.PHONY: wpk2-offline-build wpk2-offline-check wpk2-offline-bench
build/wpk2_offline_value_test: tests/wpk2_offline_value.cpp tools/wpk9_offline/value.hpp | build
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) -DWPK2_ENDGAME $< -o $@
wpk2-offline-build: wpk2-recalibrated-build build/wpk2_offline
wpk2-offline-check: wpk2-offline-build build/wpk2_offline_value_test
	build/wpk2_offline_value_test
	node tests/wpk2_offline_value.mjs
	node tests/wpk2_offline_learning.mjs
	node tests/wpk2_offline_play.mjs
	node tools/wpk9_offline/report.mjs check
wpk2-offline-bench: wpk2-offline-build
	node tools/wpk9_offline/bench.mjs OnlineCal1 isolated
.PHONY: wpk2-full-check wpk2-full-stress
wpk2-full-check: wpk2-offline-build build/wpk2_referee build/wpk2_public build/wpk2e
	node tests/wpk2_full_model.mjs
	node tests/wpk2_full_learning.mjs
	node tests/wpk2_full_roster.mjs
	node tests/wpk2_full_play.mjs
	node tools/wpk9_full/report.mjs check
wpk2-full-stress: wpk2-offline-build build/wpk2_public
	node tools/wpk9_full/stress.mjs
.PHONY: wpk2-capacity-check
wpk2-capacity-check:
	node tests/wpk2_capacity_heads.mjs
	node tests/wpk2_capacity_report.mjs
wpk2-play-check: wpk2-full-check
wpk2-play-check: wpk2-offline-check build/wpk2e build/wpk2_referee build/wepoker9 build/wpk2_combined build/wpk2_public wpk2-fusion-check wpk2-balance-check build/wpk2_retry_fusion build/wpk2_recall build/wpk2_envelope wpk2-bayes-check wpk2-hybrid-check wpk2-recalibrated-check
	node tests/wpk2_defaults.mjs
	node tests/wpk2_play.mjs
	node tests/wpk2_play_history.mjs
	node tests/wpk2_notebook.mjs
	node tests/wpk2_contenders.mjs
wpk2-field-check: build/wpk2e build/wpk2_history build/wpk2_field build/wpk2 build/wpk2_future build/wpk2_gated
	node tests/wpk2_field.mjs
	python3 -B tests/wpk2_future.py
wpk2-research-check: wpk2-table-check wpk2-session-check wpk2-river-check wpk2-precision-check wpk2-field-check wpk2-play-check wpk2-combined-check wpk2-blockers-check wpk2-drift-check wpk2-retry-check wpk2-pool-check build/wpk2_three
	build/wpk2_three --check
WPK2_OUT ?= dist/WPK9-v2-Mac.zip
wpk2-package: build/wpk2_referee build/wpk2_combined build/wpk2_public build/wpk2_history build/wpk2e build/wpk2_memory build/wpk2_fusion build/wpk2_balance build/wpk2_retry_fusion build/wpk2_recall build/wpk2_envelope build/wpk2_adaptive build/wpk2_hybrid build/wpk2_recalibrated build/wpk2_offline
	python3 -B tools/wpk9_v2/export.py "$(WPK2_OUT)"
wpk2-river-check: build/wpk2_river build/wpk2_river_test build/wpk2e
	build/wpk2_river_test versions/wpk9-v2/models/t7pd.wpk
	python3 -B tests/wpk2_river.py
wpk2-precision-check: build/wpk2_precision_test build/wpk2_precise build/wpk2e
	node tools/wpk9_precision/catalog.mjs verify
	build/wpk2_precision_test versions/wpk9-v2/precision/preflop.wpo --full
	python3 -B tests/wpk2_precision.py
wpk2: build/wpk2 build/wpk2r build/wpk2e
wpk2-train-tools: build/wpk2_actions build/wpk2_deals build/wpk2_arena build/wpk2_range_test build/wpk2_odds build/wpk2_teacher build/wpk2_sessions build/wpk2_history
wpk2-check: wpk2 wpk2-train-tools build/wpk2_cards build/wpk2_core build/wpk2_runouts build/wpk2_phh build/wpk2_predict
	build/wpk2_cards
	python3 -B tests/wpk2_worker.py
	node tests/wpk2_api.mjs
	node tests/wpk2_evidence.mjs
	node tests/wpk2_runouts.mjs
	python3 -B tests/wpk2_teacher.py
	python3 -B tests/wpk2_phh.py
	python3 -B tests/wpk2_predict.py
	node tests/wpk2_phh.mjs
wpk2-history-check: wpk2 build/wpk2_history build/wpk2_sessions build/wepoker9
	node tests/wpk2_history.mjs
wpk2-lab-check: wpk2-check wpk9-setup wpk2-history-check
	node tests/wpk2_ark.mjs "$(TRAINER_DIR)"
# Verify the published snapshot from a clean source tree, without executing
# the research engines or assuming experiments outside this snapshot exist.
.PHONY: wpk2-checkpoint-verify
wpk2-checkpoint-verify:
	cd versions/wpk9-v2 && shasum -a 256 -c SHA256SUMS --quiet
	cd tools/wpk9_external/data && shasum -a 256 -c SHA256SUMS --quiet
	node tools/wpk9_v2/summary.mjs reports/wpk9-v2.csv --available --check
	node tools/wpk9_v2/experiment_tables.mjs --check
	node tools/wpk9_v2/checks.mjs
	node tools/wpk9_v2/checks.mjs --session
	node tools/wpk9_v2/release.mjs check
	node tools/wpk9_combined/trial.mjs verify
	node tools/wpk9_play/defaults.mjs verify
	node tools/wpk9_fusion/trial.mjs verify
	node tools/wpk9_fusion/release.mjs verify
	node tools/wpk9_finalist/trial.mjs verify versions/wpk9-v2/finalist normal
	node tools/wpk9_finalist/trial.mjs verify versions/wpk9-v2/finalist fusion
	node tools/wpk9_pool/trial.mjs verify screen
	node tools/wpk9_pool/trial.mjs verify exam
	node tools/wpk9_selector/fit.mjs verify
	node tools/wpk9_fusion/trace.mjs verify
	node tools/wpk9_retry/incidents.mjs verify
	node tools/wpk9_v2/ark_evidence.mjs verify
	node tools/wpk9_play/graduation.mjs
wpk2-verify:
	node tools/wpk9_selector/fit.mjs verify
	node tools/wpk9_selector/trial.mjs verify
	node tools/wpk9_recall/study.mjs verify
	node tools/wpk9_recall/retest.mjs verify
	node tools/wpk9_recall/trial.mjs verify
	node tools/wpk9_recall/trace.mjs verify
	node tools/wpk9_envelope/study.mjs verify
	node tools/wpk9_envelope/trial.mjs verify
	python3 -B tools/wpk9_pool/check.py
	node tools/wpk9_pool/trial.mjs verify screen
	node tools/wpk9_pool/trial.mjs verify exam
	node tools/wpk9_phh/fit.mjs verify
	python3 -B tools/wpk9_phh/predict.py verify
	node tools/wpk9_phh/forecast.mjs verify
	node tools/wpk9_v2/ark_evidence.mjs verify
	python3 -B tools/wpk9_v2/budgets.py
	python3 -B tools/wpk9_v2/verify_student.py
	node tests/wpk2_checks.mjs
	node tools/wpk9_v2/checks.mjs
	node tools/wpk9_v2/release.mjs check
	node tools/wpk9_v2/pilots.mjs verify
	node tools/wpk9_history/trial.mjs verify
	node tools/wpk9_precision/catalog.mjs verify
	node tools/wpk9_precision/audit.mjs verify
	node tools/wpk9_river/measure.mjs verify
	python3 -B tools/wpk9_table/assess.py --verify
	node tools/wpk9_table/trial.mjs verify
	node tools/wpk9_session/controls.mjs verify
	node tools/wpk9_v2/checks.mjs --session
	node tools/wpk9_retry/audit.mjs verify
	node tools/wpk9_retry/incidents.mjs verify
	node tools/wpk9_session/windows.mjs verify
	node tools/wpk9_field/trial.mjs verify
	node tools/wpk9_combined/trial.mjs verify
	node tools/wpk9_play/defaults.mjs verify
	node tools/wpk9_fusion/pilot.mjs verify
	node tools/wpk9_fusion/trial.mjs verify
	node tools/wpk9_fusion/endurance.mjs verify
	node tools/wpk9_fusion/trace.mjs verify
	node tools/wpk9_fusion/grid.mjs verify
	node tools/wpk9_defense/inspect.mjs verify
	node tools/wpk9_defense/three.mjs verify
	node tools/wpk9_balance/measure.mjs verify
	node tools/wpk9_balance/trial.mjs verify
	node tools/wpk9_fusion/circuit.mjs verify
	node tools/wpk9_fusion/release.mjs verify
	node tools/wpk9_finalist/trial.mjs verify
	node tools/wpk9_transfer/trial.mjs verify
	node tools/wpk9_generations/study.mjs verify
	node tools/wpk9_play/graduation.mjs
	node tools/wpk9_combined/ranges.mjs verify
	node tools/wpk9_joint/measure.mjs verify
	node tools/wpk9_joint/trial.mjs verify
	node tools/wpk9_blockers/audit.mjs verify
	node tools/wpk9_round/study.mjs verify
	node tools/wpk9_drift/measure.mjs verify
	node tools/wpk9_drift/confirm.mjs verify
	node tools/wpk9_drift/trial.mjs verify
	@set -e; folder=$$(mktemp -d); trap 'rm -rf "$$folder"' EXIT; python3 -B tools/wpk9_v2/counter.py "$$folder/peer" --frozen
WPK2_ROOM ?= 0
wpk2-match: wpk2 wpk9-setup
	@set -e; mkdir -p .local/wpk2; folder=$$(mktemp -d .local/wpk2/match-XXXXXX); \
	TRAINER_DIR="$(TRAINER_DIR)" node tools/wpk9_v2/replay.mjs sample "$$folder/match" "$$folder/复盘.html" "$(WPK2_ROOM)"; \
	printf '\n%s/%s/复盘.html\n' "$$PWD" "$$folder"
wpk2-demo: wpk2
	node tools/wpk9_v2/engine.mjs < versions/wpk9-v2/examples/public.jsonl
build/wepoker9: tools/wepoker9.cpp build/multi_search.o build/multi_refinement.o build/common.o $(WPK9_CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) -o $@
# Keep experimental candidates separate from an incumbent running a match.
build/wpk9_search_impl.o: src/multi_search.cpp | build
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) -c $< -o $@
build/wpk9_search: tools/wepoker9.cpp build/wpk9_search_impl.o build/multi_refinement.o build/common.o $(WPK9_CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) -o $@
build/wpk9_train: tools/wpk9_train.cpp build/common.o $(WPK9_CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) -o $@
.PHONY: wpk9-search-test
wpk9-search-test: build/wpk9_search build/wpk9_train
	python3 -B tests/wpk9_search_test.py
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

# Offline nine-seat laboratory. Keep default HU and existing WPK9 entry points unchanged.
WPK9_CONFIG := versions/wpk9-v1/config
WPK9_OUT ?= .local/wpk9-runs
WPK9_LEAGUE ?= $(WPK9_OUT)/league
WPK9_SCHEDULE ?= $(WPK9_CONFIG)/league.json
UNTIL ?= 1
.PHONY: wpk9-setup wpk9-check wpk9-smoke wpk9-cycle wpk9-weights wpk9-status
.local/wpk9_external/spiel9: tools/wpk9_external/cli.cpp tools/wpk9_external/abstraction.hpp tools/wpk9_external/build.sh $(WPK9_CORE) build/common.o
	bash tools/wpk9_external/build.sh
wpk9-setup: build/wepoker9 build/wepoker9_replay build/wpk9_search build/wpk9_train .local/wpk9_external/spiel9
	@test -x .local/wpk9_external/cfr_narrow && test -x .local/wpk9_external/cfr_wide || bash tools/wpk9_external/build.sh
	cd tools/wpk9_external/data && shasum -a 256 -c SHA256SUMS
wpk9-weights: build/wpk9_train
	mkdir -p .local/wpk9-search
	test -s .local/wpk9-search/v07-524288-71001.json || build/wpk9_train --deals 524288 --seed 71001 --output .local/wpk9-search/v07-524288-71001.json
	test -s .local/wpk9-search/v07-r18-524288-71001.json || build/wpk9_train --deals 524288 --seed 71001 --opponent-open-to 18 --output .local/wpk9-search/v07-r18-524288-71001.json
wpk9-check: wpk9-setup wpk9-search-test wepoker9-check
	node tests/wpk9_external.mjs
	node tests/wpk9_external_projection.mjs
	node tests/wpk9_equity.mjs
	node tests/wpk9_agents_test.mjs
	node tests/wpk9_agents_isolation.mjs "$(TRAINER_DIR)" 100
	node tests/wpk9_imitation.mjs "$(TRAINER_DIR)" tools/wpk9_imitation/synthetic.json
	node tests/wpk9_metrics.mjs
	node tests/wpk9_ledger.mjs "$(TRAINER_DIR)"
	node tests/wpk9_lab.mjs "$(TRAINER_DIR)"
	node tests/wpk9_ark.mjs "$(TRAINER_DIR)"
wpk9-smoke: wpk9-setup
	node tools/wpk9.mjs run "$(WPK9_OUT)/smoke" $(WPK9_CONFIG)/smoke.json "$(TRAINER_DIR)"
	TRAINER_DIR="$(TRAINER_DIR)" node tools/wpk9.mjs verify "$(WPK9_OUT)/smoke" --ledger --inputs
wpk9-cycle: wpk9-setup
	node tools/wpk9.mjs cycle "$(WPK9_LEAGUE)" "$(WPK9_SCHEDULE)" "$(UNTIL)" "$(TRAINER_DIR)"
wpk9-status:
	node tools/wpk9.mjs status "$(WPK9_LEAGUE)"
