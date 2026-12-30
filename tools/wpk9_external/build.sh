#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
src=tools/wpk9_external
out=.local/wpk9_external
mkdir -p "$out"
objects=(build/game.o build/multi_betting.o build/multi_settlement.o)
flags=(-Wall -Wextra -std=c++20 -O3 -Iinclude -isystem .local/include)
if [[ ${1:-} == train ]]; then
  python="${PYTHON:-python3}"
  flags+=(-fPIC -fvisibility=hidden -shared)
  if [[ "$(uname -s)" == Darwin ]]; then flags+=(-undefined dynamic_lookup); fi
  read -r -a includes <<< "$("$python" -B -m pybind11 --includes)"
  ext=$("$python" -B -c 'import sysconfig; print(sysconfig.get_config_var("EXT_SUFFIX"))')
  "${CXX:-c++}" "${flags[@]}" "${includes[@]}" "$src/state.cpp" "${objects[@]}" -o "$out/independent9$ext"
elif [[ $# == 0 ]]; then
  "${CXX:-c++}" "${flags[@]}" "$src/cli.cpp" "${objects[@]}" build/common.o -o "$out/spiel9"
  # One binary per tree. Its basename selects the policy loaded on startup.
  ln -sf spiel9 "$out/cfr_wide"
  ln -sf spiel9 "$out/cfr_narrow"
else
  echo "usage: $0 [train]" >&2; exit 2
fi
