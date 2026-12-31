# Third-party parts

| Part | Where | Licence |
|---|---|---|
| Sora and Noto fonts | `design/fonts` | SIL Open Font License 1.1, texts in `design/fonts/COPYRIGHT-*.txt` |
| three.js | installed by npm, part of the built page | MIT |
| Vite (build tool) and its packages | installed by npm, not part of the repository | see each package in `node_modules` |
| socket2, libc (Rust crates) | downloaded by Cargo, part of the built server | MIT OR Apache-2.0 |
| Unicode 15.1.0 tables | `server/src/unicode.rs` | Unicode License v3, https://www.unicode.org/license.txt |

A built `dist/` contains three.js and the fonts: keep their licence texts when you pass it on.
