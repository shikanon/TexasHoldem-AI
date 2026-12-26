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

build/controller_test: tests/controller_test.cpp $(CORE)
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) $(filter %.cpp %.o,$^) $(LDLIBS) -o $@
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
