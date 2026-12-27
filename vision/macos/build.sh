#!/bin/bash
set -eu
cd "$(dirname "$0")/../.."
mkdir -p build/vision
sources=(vision/macos/OCR.swift vision/macos/Guard.swift vision/macos/Native.swift)
if [ "${1:-}" = --window-test ]; then
    xcrun swiftc -D TRAINER_WINDOW_TEST -swift-version 5 -O -whole-module-optimization -num-threads 1 -parse-as-library -target "$(uname -m)-apple-macosx14.0" "${sources[@]}" vision/macos/CLI.swift -o build/vision/holdem-mac-window-test
    exit
fi
xcrun swiftc -swift-version 5 -O -whole-module-optimization -num-threads 1 -parse-as-library -target "$(uname -m)-apple-macosx14.0" "${sources[@]}" vision/macos/CLI.swift -o build/vision/holdem-mac
if [ "${1:-}" = --test ]; then
    xcrun swiftc -swift-version 5 -parse-as-library -target "$(uname -m)-apple-macosx14.0" "${sources[@]}" tests/vision-macos.swift -o build/vision/test-mac
    build/vision/test-mac
    node tests/vision-macos.mjs
    node tests/vision-native-driver.mjs
fi
