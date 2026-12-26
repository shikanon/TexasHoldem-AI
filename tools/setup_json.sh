#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
path=.local/include/nlohmann/json.hpp
digest=aaf127c04cb31c406e5b04a63f1ae89369fccde6d8fa7cdda1ed4f32dfc5de63
verify() { echo "$digest  $1" | shasum -a 256 -c -; }
if test -f "$path" && verify "$path"; then exit 0; fi
mkdir -p "$(dirname "$path")"
trap 'rm -f "$path.part"' EXIT
curl -fsSL --max-time 90 --retry 3 https://raw.githubusercontent.com/nlohmann/json/v3.12.0/single_include/nlohmann/json.hpp -o "$path.part"
verify "$path.part"
mv "$path.part" "$path"
