#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
root=$PWD
cd .local/wpk9_external/GTOpen-cce623385cd9bf05868a8c05e0715b678b62ad06
cp "$root/tests/wpk9_external_audit.rs" crates/solver/examples/wpk9_audit.rs
CARGO_PROFILE_RELEASE_LTO=false cargo build --locked --release -j1 -p solver --example wpk9_audit
target/release/examples/wpk9_audit "$root/build/wepoker9_replay" "$root"/tools/wpk9_external/data/gtopen-*.json
