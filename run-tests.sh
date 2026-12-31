#!/bin/sh
# All tests, offline: the page's logic in Node (rooms, sun, fit, merge, model finishes) and the Rust server
# against a pretend smart home on 127.0.0.1. Needs Node 22 (after `npm install`) and Rust 1.97 or newer.
set -e
cd "$(dirname "$0")"
for t in rooms sun fit merge finish; do node "tests/$t.test.mjs"; done
cargo test --manifest-path server/Cargo.toml --locked
